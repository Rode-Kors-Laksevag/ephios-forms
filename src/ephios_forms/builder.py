"""Formbricks forms and responses with ephios permissions and approvals."""

import json
import mimetypes
import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from urllib.parse import unquote
from uuid import uuid4

import requests
from django import forms
from django.core import signing
from django.core.exceptions import ValidationError
from django.db import transaction
from django.http import HttpResponse, HttpResponseForbidden, JsonResponse
from django.template.loader import render_to_string
from django.urls import reverse
from django.utils.crypto import salted_hmac
from django.utils.dateparse import parse_datetime
from django.utils.http import content_disposition_header
from django.utils.text import Truncator
from django.utils.timezone import localdate, now
from django.utils.translation import gettext as _
from django.views import View
from django.views.generic import TemplateView
from dynamic_preferences.registries import global_preferences_registry

from ephios.core.consequences import ConsequenceError
from ephios.core.models import Consequence, UserProfile
from ephios.extra.mixins import CustomPermissionRequiredMixin

from ephios_forms import formbricks, history
from ephios_forms.models import FormRecord
from ephios_forms.services import AnswerApprovalHandler

# Formbricks' largest page of answers.
LIST_LIMIT = 250
# What the page reads of a Formbricks survey; its own copy of the questions stays on the server.
FIELDS = ("id", "name", "status", "updatedAt", "archivedAt", "languages", "endings", "metadata")
# What the builder may save of one.
SURVEY_FIELDS = (
    *("name", "status", "metadata", "hiddenFields", "welcomeCard", "blocks", "endings"),
    *("defaultLanguage", "updatedAt"),
)
GRADABLE = {"short", "radio", "checkbox", "dropdown"}
SALT = "forms.builder.answer"
UPLOAD_SALT = "forms.builder.upload"
MAX_HOURS = 72
MIME_OVERRIDES = {
    "ico": "image/x-icon",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "mkv": "video/x-matroska",
    "rar": "application/vnd.rar",
    "7z": "application/x-7z-compressed",
}


def relay(response):
    return HttpResponse(
        response.content, status=response.status_code, content_type="application/json"
    )


SUBMIT_OR_MANAGE = ("forms_plugin.submit_forms", "forms_plugin.manage_forms")


def can_manage(user):
    return user.has_perm("forms_plugin.manage_forms")


def questions(form):
    return [item for part in form.get("sections", []) for item in part.get("questions", [])]


def key_of(item):
    """The question's answer key: the correct texts of a short answer, else the correct options."""
    if item.get("type") == "short":
        return [text.strip() for text in item.get("correctText") or [] if text.strip()]
    return item.get("correct") or []


def grade(form, values):
    """A quiz answer's score and feedback, from the answer key only editors' browsers get."""
    score, feedback = {"earned": 0, "max": 0}, {}
    for item in questions(form):
        key = key_of(item)
        if item.get("type") not in GRADABLE or not key:
            continue
        if item["type"] == "short":
            value = str(values.get(item["id"]) or "").strip().casefold()
            correct = bool(value) and value in [text.casefold() for text in key]
            answer = key
        else:
            expected = [item["options"][i] for i in key if 0 <= i < len(item["options"])]
            if item["type"] != "checkbox":
                expected = expected[:1]
            picked = values.get(item["id"], [])
            picked = picked if isinstance(picked, list) else [picked]
            # The picks and the key hold the same options; a pick can be any JSON value.
            correct = (
                all(p in expected for p in picked) and all(e in picked for e in expected)
                if item["type"] == "checkbox"
                else len(picked) == 1 and picked[0] in expected
            )
            answer = expected
        points = item.get("points") or 0
        feedback[item["id"]] = {
            "points": points,
            "earned": points if correct else 0,
            "correct": correct,
        }
        if not correct and form["settings"].get("showCorrect", True):
            feedback[item["id"]]["answer"] = answer
        score["earned"] += feedback[item["id"]]["earned"]
        score["max"] += points
    return score, feedback


def owner(user, survey_id):
    return salted_hmac(SALT, f"{survey_id}:{user.pk}").hexdigest()


def stamp(body, user, form, request_key=None, files=None):
    """Add signed metadata to the request body and return the same metadata for approval."""
    anonymous = not form["settings"].get("collectName", True)
    values = body.get("data") or {}
    record = {
        "request_key": request_key,
        "anonymous": anonymous,
        "user": "" if anonymous else user.get_full_name(),
        "person": None if anonymous else str(user.pk),
        "owner": owner(user, body["surveyId"]),
        "approval_required": bool(needs_approval(form)),
        "files": files or {},
        "summary": summary(form, values),
        "labels": {
            item["id"]: item.get("label", "") for item in questions(form) if item["id"] in values
        },
    }
    sign(body, record)
    return record


def sign(body, record):
    """Signs the record into the answer's hidden field, which anyone answering on the public page can also set."""
    signed = signing.dumps(record, salt=SALT, compress=True)
    if len(signed) > 16000:
        raise ValidationError(
            _("The form's metadata is too large. Reduce the number of questions.")
        )
    body["embeddedData"] = {"ephios": signed}


def needs_approval(form):
    s = form["settings"]
    return s.get("approval") and s.get("collectName", True)


def summary(form, values, created_at=None):
    """One calculation for the response list and the stock approval, read from the question types."""
    asked = questions(form)
    items = [item for item in asked if values.get(item["id"]) not in (None, "")]

    def number(item):
        return item.get("validate") and (item.get("validation") or {}).get("kind") == "number"

    def dated(item):
        return item.get("type") == "date" and (item.get("date") or {}).get("year")

    def span(value):
        """A working hours answer's day and length in hours; saved as 2026-11-20T18:00/21:30."""
        start, end = value.split("/")
        day = date.fromisoformat(start[:10])
        # An end before the start falls on the day after.
        first, last = (
            forms.DateTimeField().clean(f"{day + timedelta(days=clock < start[11:])}T{clock}")
            for clock in (start[11:], end)
        )
        return day, (last.astimezone(UTC) - first.astimezone(UTC)) / timedelta(hours=1)

    day = next(
        (date.fromisoformat(str(values[item["id"]])[:10]) for item in items if dated(item)), None
    )
    # Working hours come from the questions that ask for them, and from no other date or time.
    spans = [
        span(str(values[item["id"]]))
        for item in items
        if dated(item) and item.get("hours") and "/" in str(values[item["id"]])
    ]
    hours = round(sum(length for __, length in spans), 2)
    if not 0 < hours <= MAX_HOURS:
        hours = None
    text = next(
        (item for item in items if item.get("type") in ("short", "paragraph") and not number(item)),
        None,
    )
    when = (
        min(spans)[0]
        if spans
        else day or localdate(datetime.fromisoformat(created_at) if created_at else now())
    )
    return {
        "title": Truncator(values[text["id"]]).chars(60) if text else form.get("title", ""),
        "date": when.isoformat(),
        "hours": hours,
    }


def number_value(value):
    try:
        value = Decimal(re.sub(r"\s", "", str(value)).replace(",", "."))
        if value.is_finite():
            return value
    except InvalidOperation:
        pass
    raise ValidationError(_("Enter a valid number."))


def submission_values(form, supplied):
    """Validate required answers along the chosen route, before native value validation."""
    sections, visited, values = form.get("sections", []), set(), {}
    index = 0
    while index < len(sections):
        if index in visited:
            raise ValidationError(_("The form's routing does not reach Submit."))
        visited.add(index)
        part = sections[index]
        target = part.get("after", "next")
        for item in part["questions"]:
            if item["type"] == "info":
                continue
            value = supplied.get(item["id"])
            empty = value in (None, "", [], {}) or isinstance(value, str) and not value.strip()
            if item.get("required") and (
                empty
                or item["type"] in {"grid", "checkgrid"}
                and isinstance(value, dict)
                and any(not value.get(row) for row in item["rows"])
            ):
                raise ValidationError(
                    _("An answer is required for %(question)s.") % {"question": item["label"]}
                )
            if empty:
                continue
            if item.get("validate") and item.get("validation", {}).get("kind") == "number":
                value = str(number_value(value))
            values[item["id"]] = value
            if item["type"] in {"radio", "dropdown"} and item.get("goToByAnswer"):
                for choice_id, label, goto in zip(item["optionIds"], item["options"], item["goTo"]):
                    if value in (choice_id, label):
                        target = goto or "next"
                        break
        if target == "submit":
            break
        index = next(
            (i for i, section in enumerate(sections) if section.get("id") == target), index + 1
        )
    return values


def upload_claim(user, survey_id, element_id, url):
    return {"owner": owner(user, survey_id), "survey": survey_id, "element": element_id, "url": url}


def verified_files(user, survey_id, form, values, proofs, previous=None):
    """New attachments need our upload receipt; edits may retain verified saved attachments."""
    if not isinstance(proofs, dict):
        raise ValidationError(_("Invalid request."))
    retained = (record_of(previous) or {}).get("files", {}) if previous else {}
    native = {
        item["elementId"]: item["fileUrls"]
        for item in (previous or {}).get("answers", [])
        if isinstance(item.get("fileUrls"), list)
    }
    verified = {}
    for item in questions(form):
        if item.get("type") != "file" or item["id"] not in values:
            continue
        urls = values[item["id"]]
        if not isinstance(urls, list) or any(not isinstance(url, str) for url in urls):
            raise ValidationError(_("Invalid response."))
        for url in urls:
            if url in retained.get(item["id"], []) and url in native.get(item["id"], []):
                continue
            proof = proofs.get(url)
            try:
                claim = signing.loads(proof, salt=UPLOAD_SALT) if isinstance(proof, str) else None
            except signing.BadSignature:
                claim = None
            if claim != upload_claim(user, survey_id, item["id"], url):
                raise ValidationError(_("Upload this attachment again before submitting."))
        verified[item["id"]] = urls
    return verified


def approval_data(form, picked, survey_id, response_id):
    """What the approval card shows and the working hours it grants."""
    return {
        **picked,
        "kind": form.get("title", ""),
        "date": date.fromisoformat(picked["date"]),
        "reason": picked["title"],
        "summary_key": summary_key(picked),
        "survey": survey_id,
        "response": response_id,
    }


def summary_key(picked):
    return salted_hmac(SALT, json.dumps(picked, sort_keys=True)).hexdigest()


def approvals(answer_ids):
    """Each answer's stock approval state and its label, in one query."""
    requests_qs = Consequence.objects.filter(
        slug=AnswerApprovalHandler.slug, data__response__in=list(answer_ids)
    )
    labels = {
        "needs_confirmation": _("Requested"),
        "executed": _("Approved"),
        "denied": _("Rejected"),
    }
    return {
        c.data["response"]: {
            "state": c.state,
            "label": labels.get(c.state, c.get_state_display()),
            "summary": {**c.data, "date": str(c.data.get("date", ""))},
        }
        for c in requests_qs
    }


def open_form(survey_id, *, include_closed=False):
    """A workspace form; submissions require it to be open, a PDF and a delete page do not."""
    survey = formbricks.api("GET", f"/api/v3/surveys/{formbricks.checked(survey_id)}")
    if survey.status_code not in (403, 404):
        survey.raise_for_status()
    data = survey.json()["data"] if survey.ok else {}
    workspace_id = global_preferences_registry.manager()["forms__formbricks_workspace_id"]
    if (
        not workspace_id
        or data.get("workspaceId") != workspace_id
        or not include_closed
        and (data.get("status") != "inProgress" or data.get("archivedAt"))
    ):
        return None
    form = (data.get("metadata") or {}).get("ephios", {})
    return {**form, "settings": form.get("settings", {})}


def list_answers(params=None):
    """Every sent-in answer Formbricks lists for these filters, read page by page; one only started is left out."""
    params = {
        **(params or {}),
        "workspaceId": global_preferences_registry.manager()["forms__formbricks_workspace_id"],
        "limit": LIST_LIMIT,
    }
    answers = []
    while True:
        listing = formbricks.api("GET", "/api/v3/responses", params=params)
        listing.raise_for_status()
        page = listing.json()
        answers += [answer for answer in page["data"] if answer["finished"]]
        params["cursor"] = page["meta"]["nextCursor"]
        if not params["cursor"]:
            return answers


def delete_answers(ids):
    """Deletes answers 100 at a time, as Formbricks takes them; returns Formbricks' refusal, if any."""
    workspace_id = global_preferences_registry.manager()["forms__formbricks_workspace_id"]
    for start in range(0, len(ids), 100):
        deleted = formbricks.api(
            "POST",
            "/api/v3/responses/batch-delete",
            params={"workspaceId": workspace_id},
            json={"ids": ids[start : start + 100]},
        )
        if not deleted.ok:
            return deleted
        result = deleted.json()["data"]
        batch = ids[start : start + 100]
        removed = result.get("deletedIds", batch if result["deleted"] == len(batch) else [])
        AnswerApprovalHandler.forget(response__in=removed)
        if set(removed) != set(batch):
            raise ValidationError(
                _("Some responses could not be deleted. Reload the response list.")
            )
    return None


def previous_answer(user, survey_id, request_key=None):
    """Find a member's existing response or a completed submission being retried."""
    for answer in list_answers({"surveyId": survey_id}):
        record = record_of(answer) or {}
        if request_key is not None and record.get("request_key") != request_key:
            continue
        if record.get("owner") == owner(user, survey_id):
            return answer
    return None


def access(survey):
    """Keep member forms and quiz keys behind Formbricks' native link gate."""
    form = (survey.get("metadata") or {}).get("ephios") or {}
    # A quiz stays locked: the public page hands the whole form, answer key included, to the browser.
    public = (
        form.get("settings", {}).get("public")
        and not form["settings"].get("quiz")
        and global_preferences_registry.manager()["forms__formbricks_public_url"]
    )
    return {"singleUse": {"enabled": not public, "isEncrypted": True}}


def answers_of(answer):
    """Extract an answer's values in the builder's shape from Formbricks' own list."""
    values = {}
    for item in answer.get("answers") or []:
        if "selections" in item:
            picked = [
                s["optionLabel"]
                if s.get("match") == "exact" and s.get("optionLabel")
                else s["rawValue"]
                for s in item["selections"]
            ]
            single = item["elementType"] == "multipleChoiceSingle"
            values[item["elementId"]] = (picked or [""])[0] if single else picked
        elif "rows" in item:
            rows = {}
            for row in item["rows"]:
                rows.setdefault(row["rawKey"], []).append(row["rawValue"])
            values[item["elementId"]] = rows
        elif "fields" in item:
            values[item["elementId"]] = {
                field["fieldLabel"] or field["fieldId"]: field["valueText"]
                for field in item["fields"]
            }
        else:
            values[item["elementId"]] = next(
                item[key]
                for key in ("valueText", "valueNumber", "valueDate", "fileUrls", "rawValue")
                if key in item
            )
    values.update({
        item["key"]: item["rawValue"]
        for item in answer.get("unresolved", [])
        if item["reason"] in {"elementNotInSurvey", "valueShapeMismatch"}
    })
    return values


def record_of(answer):
    """The record ephios signed into the answer's hidden field "ephios", else None."""
    entry = next((e for e in answer.get("embeddedData") or [] if e.get("key") == "ephios"), None)
    try:
        return signing.loads(entry["value"], salt=SALT) if entry else None
    except signing.BadSignature:
        return None


def owns_answer(user, answer):
    record = record_of(answer) or {}
    return record.get("owner") == owner(user, answer["surveyId"])


def readable(answer, form=None, approval=None, manager=False):
    """The answer as the page reads it: the checked record in plain JSON, summed up by the form as it is now, and no contact."""
    record = {
        **(record_of(answer) or {"anonymous": True, "user": ""}),
        "answers": answers_of(answer),
    }
    for key in ("fields", "score", "feedback", "owner", "request_key"):
        record.pop(key, None)
    if form:
        options = form["settings"]
        record.setdefault(
            "approval_required", bool(needs_approval(form) and not record.get("anonymous", True))
        )
        score, feedback = grade(form, record["answers"]) if options.get("quiz") else (None, {})
        record["score"] = score if manager or options.get("showPoints", True) else None
        record["feedback"] = {
            key: {
                name: value
                for name, value in result.items()
                if manager
                or options.get(
                    {"correct": "showMissed", "answer": "showCorrect"}.get(name, "showPoints"), True
                )
            }
            for key, result in feedback.items()
        }
        if approval:
            record["summary"] = approval["summary"]
        elif not record.get("summary"):
            # An unsigned answer holds any JSON; one the summary cannot read shows its date only.
            try:
                record["summary"] = summary(form, record["answers"], answer["createdAt"])
            except (ValidationError, ValueError, TypeError, AttributeError, OverflowError):
                record["summary"] = {"date": answer["createdAt"][:10], "hours": None}
    return {
        **record,
        "id": answer.get("id"),
        "formId": answer.get("surveyId"),
        "time": answer.get("createdAt"),
        "edited": answer.get("updatedAt", answer.get("createdAt")) != answer.get("createdAt"),
        "approval": approval,
    }


def listed(answer, form=None, approval=None, manager=False):
    """The readable answer with its rendered list-item row, which the page's lists show as it is."""
    record = readable(answer, form, approval, manager)
    files = [
        record["answers"].get(item["id"])
        for item in questions(form or {})
        if item.get("type") == "file"
    ]
    context = {
        "event_list": [{**record, "get_absolute_url": f"#answer-{record['id']}"}],
        "form": form,
        "sent": parse_datetime(record["time"]),
        "attachments": sum(len(urls) for urls in files if isinstance(urls, list)),
    }
    return {**record, "row": render_to_string("forms_plugin/fragments/answer_rows.html", context)}


def relay_answer(answer, form=None):
    """Ends a member's write; hours the sender decides themselves are granted at once, as stock adds them."""
    request = Consequence.objects.filter(
        slug=AnswerApprovalHandler.slug,
        state=Consequence.States.NEEDS_CONFIRMATION,
        data__response=answer["id"],
    ).first()
    if request and AnswerApprovalHandler.decides_own(request):
        try:
            # A refusal is undone, so the request waits to be decided as any other.
            with transaction.atomic():
                request.confirm(request.user)
        except ConsequenceError:
            pass
    approval = approvals([answer["id"]]).get(answer["id"])
    return JsonResponse({"data": listed(answer, form, approval)})


class FormBuilderView(CustomPermissionRequiredMixin, TemplateView):
    permission_required = SUBMIT_OR_MANAGE
    any_perm = True

    template_name = "forms_plugin/builder.html"

    def get_context_data(self, **kwargs):
        return super().get_context_data(
            builder_data={
                "canEdit": can_manage(self.request.user),
                "publicUrl": global_preferences_registry.manager()["forms__formbricks_public_url"],
                "logUrl": self.request.user.has_perm("modellogging.view_logentry")
                and reverse("core:log"),
            },
            **kwargs,
        )


class FormbricksView(CustomPermissionRequiredMixin, View):
    permission_required = SUBMIT_OR_MANAGE
    any_perm = True

    def dispatch(self, request, *args, **kwargs):
        request.json = {}
        if request.content_type == "application/json" and request.body:
            try:
                request.json = json.loads(request.body)
                if not isinstance(request.json, dict):
                    raise TypeError
            except (ValueError, TypeError):
                return JsonResponse({"message": _("Invalid request.")}, status=400)
        try:
            return super().dispatch(request, *args, **kwargs)
        except ValidationError as error:
            return JsonResponse({"message": "; ".join(error.messages)}, status=400)
        except requests.RequestException:
            return JsonResponse(
                {"message": _("The forms service is unavailable. Please retry.")}, status=502
            )


def survey_body(request):
    """The fields the builder saves. Formbricks refuses a save whose workspace is not the survey's own."""
    body = {key: request.json[key] for key in SURVEY_FIELDS if key in request.json}
    if "metadata" in body:
        body.update(access(body))
    return {
        **body,
        "workspaceId": global_preferences_registry.manager()["forms__formbricks_workspace_id"],
    }


@transaction.atomic
def keep(survey):
    """Saves the form's row as the form is now, writes what the save changed to its edit history and returns the row's id."""
    title = (survey.get("name") or "")[:255]
    form = (survey.get("metadata") or {}).get("ephios") or {}
    record, __ = FormRecord.objects.select_for_update().get_or_create(
        survey=survey["id"], defaults={"title": title}
    )
    written = history.entries(title, form, record.title, record.form)
    record.title, record.form = title, form
    record.save()
    history.write(record, written)
    return record.pk


class SurveysView(FormbricksView):
    permission_required = "forms_plugin.manage_forms"

    def post(self, request):
        saved = formbricks.api("POST", "/api/v3/surveys", json=survey_body(request))
        if saved.ok:
            keep({**request.json, "id": saved.json()["data"]["id"]})
        return relay(saved)


class SurveyView(FormbricksView):
    permission_required = "forms_plugin.manage_forms"

    def patch(self, request, survey_id):
        path = f"/api/v3/surveys/{formbricks.checked(survey_id)}"
        saved = formbricks.api("PATCH", path, json=survey_body(request))
        if saved.ok and "metadata" in request.json:
            keep({**request.json, "id": survey_id})
        return relay(saved)


class ResponsesView(FormbricksView):
    def get(self, request):
        """The forms and the answers this user may see."""
        manager = can_manage(request.user)
        # v3 lists leave out metadata and archived forms; the v1 list carries every form whole in one call.
        listing = formbricks.api("GET", "/api/v1/management/surveys")
        if not listing.ok:
            return relay(listing)
        workspace_id = global_preferences_registry.manager()["forms__formbricks_workspace_id"]
        surveys = [
            {key: survey.get(key) for key in FIELDS}
            for survey in listing.json()["data"]
            if workspace_id and survey["workspaceId"] == workspace_id
        ]
        if manager:
            rows = dict(FormRecord.objects.values_list("survey", "pk"))
            for survey in surveys:
                survey["history"] = rows.get(survey["id"]) or keep(survey)
        forms_by_id = {
            survey["id"]: (survey["metadata"] or {}).get("ephios") for survey in surveys
        }
        answers = list_answers()
        states = approvals(answer["id"] for answer in answers)
        data = []
        for answer in answers:
            record = record_of(answer) or {}
            mine = record.get("owner") == owner(request.user, answer["surveyId"])
            if not manager and not mine:
                continue
            # An anonymous form's answers reach editors without the member behind them.
            shown = record and not record.get("anonymous")
            data.append({
                **listed(
                    answer, forms_by_id.get(answer["surveyId"]), states.get(answer["id"]), manager
                ),
                "mine": mine,
                "person": record.get("person") if shown else None,
            })
        person_ids = {int(row["person"]) for row in data if row["person"]}
        emails = (
            {
                user.pk: user.email
                for user in UserProfile.all_objects.filter(pk__in=person_ids)
            }
            if person_ids
            else {}
        )
        for row in data:
            row["email"] = emails.get(int(row["person"] or 0))
        if not manager:
            answered = {row["formId"] for row in data}
            for survey in surveys:
                form = forms_by_id[survey["id"]] or {}
                # Members get a closed form's questions only beside an answer of their own, and never the answer key.
                if survey["status"] != "inProgress" and survey["id"] not in answered:
                    form["sections"] = []
                for item in questions(form):
                    item["keyed"] = bool(key_of(item))
                    item.pop("correct", None)
                    item.pop("correctText", None)
        return JsonResponse({"data": {"surveys": surveys, "responses": data}})

    @staticmethod
    def _prepare_submission(request, survey_id, form, request_key, previous=None):
        supplied = request.json
        data = supplied.get("data", {})
        if not isinstance(data, dict):
            raise ValidationError(_("Invalid response."))
        body = {
            "surveyId": survey_id,
            "data": submission_values(form, data),
            "finished": True,
        }
        files = verified_files(
            request.user, survey_id, form, body["data"], supplied.get("fileProofs", {}), previous
        )
        return body, stamp(body, request.user, form, request_key, files)

    @transaction.atomic
    def post(self, request):
        # Serialize this member's writes; NO KEY still permits stock approval FK inserts.
        UserProfile.objects.select_for_update(no_key=True).get(pk=request.user.pk)
        survey_id = request.json.get("surveyId")
        form = open_form(survey_id)
        if form is None:
            return HttpResponseForbidden()
        try:
            request_key = str(
                forms.UUIDField(required=False).clean(request.json.get("requestKey")) or uuid4()
            )
            answer = None
            if form["settings"].get("limitOne"):
                single_use_id = owner(request.user, survey_id)
                answer = previous_answer(request.user, survey_id)
                if answer:
                    existing = record_of(answer) or {}
                    if existing.get("request_key") != request_key:
                        if (
                            existing.get("approval_required")
                            and not existing.get("anonymous")
                            and isinstance(existing.get("summary"), dict)
                            and not approvals([answer["id"]])
                        ):
                            AnswerApprovalHandler.create(
                                request.user,
                                approval_data(form, existing["summary"], survey_id, answer["id"]),
                            )
                            return relay_answer(answer, form)
                        return HttpResponseForbidden()
            else:
                single_use_id = owner(request.user, f"{survey_id}:{request_key}")
            body, record = self._prepare_submission(request, survey_id, form, request_key)
            body["singleUseId"] = single_use_id
            created_here = False
            if answer is None:
                try:
                    saved = formbricks.api("POST", "/api/v3/responses", json=body)
                except requests.RequestException:
                    answer = previous_answer(request.user, survey_id, request_key)
                    if answer is None:
                        raise
                    saved = None
                if saved is not None and saved.ok:
                    answer = saved.json()["data"]
                    created_here = True
                elif saved is not None:
                    answer = previous_answer(request.user, survey_id, request_key)
                if answer is None:
                    transaction.set_rollback(True)
                    return relay(saved)
            record = record_of(answer) or record
            if record.get("approval_required") and not approvals([answer["id"]]):
                try:
                    AnswerApprovalHandler.create(
                        request.user,
                        approval_data(form, record["summary"], survey_id, answer["id"]),
                    )
                except Exception:
                    if created_here:
                        formbricks.api(
                            "DELETE", f"/api/v3/responses/{answer['id']}"
                        ).raise_for_status()
                    raise
            return relay_answer(answer, form)
        except (ValueError, TypeError) as error:
            raise ValidationError(_("Invalid response.")) from error


class FileView(FormbricksView):
    """Uploads go through ephios, since the page may only talk to its own site, into Formbricks' storage."""

    def post(self, request):
        upload = request.FILES.get("file")
        survey_id, element_id = request.POST.get("surveyId"), request.POST.get("elementId")
        if not all((upload, survey_id, element_id)):
            raise ValidationError(_("Invalid request."))
        mime = (
            MIME_OVERRIDES.get(upload.name.rsplit(".", 1)[-1].lower())
            or mimetypes.guess_type(upload.name)[0]
        )
        if not mime or upload.size > 10 * 2**20:
            return JsonResponse(
                {"message": _("The file type is not supported, or the file is larger than 10 MB.")},
                status=400,
            )
        if open_form(survey_id) is None:
            return HttpResponseForbidden()
        workspace_id = global_preferences_registry.manager()["forms__formbricks_workspace_id"]
        signed = formbricks.client(
            "POST",
            f"/api/v1/client/{workspace_id}/storage",
            json={
                "fileName": upload.name,
                "fileType": mime,
                "surveyId": survey_id,
                "elementId": element_id,
            },
        )
        if not signed.ok:
            return relay(signed)
        target = signed.json()["data"]
        stored = requests.post(
            target["signedUrl"],
            data=target["presignedFields"],
            files={"file": (upload.name, upload, mime)},
            timeout=formbricks.TIMEOUT,
        )
        if not stored.ok:
            return HttpResponse(status=502)
        return JsonResponse({
            "data": {
                "url": target["fileUrl"],
                "proof": signing.dumps(
                    upload_claim(request.user, survey_id, element_id, target["fileUrl"]),
                    salt=UPLOAD_SALT,
                ),
            }
        })

    def get(self, request):
        """A saved response's file by question and position: editors any, members their own uploads."""
        response_id = formbricks.checked(request.GET.get("response"))
        saved = formbricks.api("GET", f"/api/v3/responses/{response_id}")
        if not saved.ok:
            return relay(saved)
        answer, element = saved.json()["data"], request.GET.get("element")
        urls = [
            url
            for item in answer.get("answers", [])
            if item["elementId"] == element and isinstance(item.get("fileUrls"), list)
            for url in item["fileUrls"]
        ]
        index = request.GET.get("index", "")
        path = urls[int(index)] if index.isdigit() and int(index) < len(urls) else ""
        mine = owns_answer(request.user, answer) and path in (record_of(answer) or {}).get(
            "files", {}
        ).get(element, [])
        workspace_id = global_preferences_registry.manager()["forms__formbricks_workspace_id"]
        private = f"/storage/{workspace_id}/private/"
        if not (
            workspace_id
            and path.startswith(private)
            and ".." not in path
            and (can_manage(request.user) or mine)
        ):
            return HttpResponseForbidden()
        stored = formbricks.api("GET", path)
        if not stored.ok:
            return relay(stored)
        # Always a download under the file's own name, never a page the browser renders.
        stem, dot, extension = unquote(path).rsplit("/", 1)[-1].rpartition(".")
        name = stem.split("--fid--")[0] + dot + extension
        return HttpResponse(
            stored.content,
            content_type="application/octet-stream",
            headers={
                "Cache-Control": "private, no-store",
                "Content-Disposition": content_disposition_header(True, name),
            },
        )


class ResponseView(ResponsesView):
    http_method_names = ["patch", "options"]

    @transaction.atomic
    def patch(self, request, response_id):
        UserProfile.objects.select_for_update(no_key=True).get(pk=request.user.pk)
        current = formbricks.api("GET", f"/api/v3/responses/{formbricks.checked(response_id)}")
        if not current.ok:
            return relay(current)
        previous = current.json()["data"]
        response_id, survey_id = previous["id"], previous["surveyId"]
        pending = (
            Consequence.objects
            .select_for_update()
            .filter(slug=AnswerApprovalHandler.slug, data__response=response_id)
            .first()
        )
        existing = record_of(previous) or {}
        if existing.get("owner") != owner(request.user, survey_id) or (
            pending
            and pending.state
            not in {Consequence.States.NEEDS_CONFIRMATION, Consequence.States.FAILED}
        ):
            return HttpResponseForbidden()
        form = open_form(survey_id)
        if form is None or not form["settings"].get("allowEdit") or form["settings"].get("quiz"):
            return HttpResponseForbidden()
        try:
            body, record = self._prepare_submission(
                request, survey_id, form, existing.get("request_key"), previous
            )
            if pending or needs_approval(form):
                # An edited answer asks anew: approving the request as it read before finds nothing.
                if pending:
                    pending.delete()
                AnswerApprovalHandler.create(
                    request.user, approval_data(form, record["summary"], survey_id, response_id)
                )
            body.pop("surveyId")
            saved = formbricks.api("PATCH", f"/api/v3/responses/{response_id}", json=body)
            if not saved.ok:
                transaction.set_rollback(True)
                return relay(saved)
            return relay_answer(saved.json()["data"], form)
        except (ValueError, TypeError) as error:
            raise ValidationError(_("Invalid response.")) from error
