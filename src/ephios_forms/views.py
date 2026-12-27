from django.contrib import messages
from django.contrib.messages.views import SuccessMessageMixin
from django.core.exceptions import ValidationError
from django.http import HttpResponseForbidden
from django.shortcuts import redirect
from django.urls import reverse
from django.utils.translation import gettext_lazy as _
from django.views.generic import FormView, TemplateView, View
from django.views.generic.base import TemplateResponseMixin
from dynamic_preferences.forms import global_preference_form_builder
from dynamic_preferences.registries import global_preferences_registry

from ephios.core.models import Consequence
from ephios.extra.mixins import CustomPermissionRequiredMixin, StaffRequiredMixin
from ephios.modellogging.recorders import InstanceActionType

from ephios_forms import formbricks, history
from ephios_forms.builder import delete_answers, open_form, relay
from ephios_forms.models import FormRecord
from ephios_forms.services import AnswerApprovalHandler


class FormsSettingsView(StaffRequiredMixin, SuccessMessageMixin, FormView):
    template_name = "forms_plugin/settings.html"
    success_message = _("Settings saved successfully.")

    def get_form_class(self):
        return global_preference_form_builder(section="forms")

    def form_valid(self, form):
        form.update_preferences()
        return super().form_valid(form)

    def get_success_url(self):
        return reverse("forms:settings")


class SurveyArchiveView(CustomPermissionRequiredMixin, TemplateView):
    """Asks before a form is archived or unarchived, as stock asks for a question."""

    permission_required = "forms_plugin.manage_forms"
    template_name = "forms_plugin/survey_confirm_archive.html"
    set_archived = False

    @property
    def action(self):
        return _("archive") if self.set_archived else _("unarchive")

    def get(self, request, survey_id, **context):
        survey = formbricks.api("GET", f"/api/v3/surveys/{formbricks.checked(survey_id)}")
        if not survey.ok:
            return relay(survey)
        survey = survey.json()["data"]
        workspace_id = global_preferences_registry.manager()["forms__formbricks_workspace_id"]
        if not workspace_id or survey["workspaceId"] != workspace_id:
            return HttpResponseForbidden()
        return self.render_to_response(self.get_context_data(title=survey["name"], **context))

    def post(self, request, survey_id):
        page = self.get(request, survey_id)
        if page.status_code != 200:
            return page
        action = "archive" if self.set_archived else "restore"
        saved = formbricks.api("POST", f"/api/v3/surveys/{formbricks.checked(survey_id)}/{action}")
        if not saved.ok:
            return relay(saved)
        for record in FormRecord.objects.filter(survey=survey_id):
            archived = [(_("Archived"), not self.set_archived, self.set_archived)]
            history.write(record, [(InstanceActionType.CHANGE, None, archived)])
        messages.success(
            request, _("Form archived.") if self.set_archived else _("Form unarchived.")
        )
        return redirect("forms:builder")


class SurveyDeleteView(SurveyArchiveView):
    """Asks before a form is deleted; a form that holds a response can only be archived."""

    template_name = "forms_plugin/survey_confirm_delete.html"

    def get(self, request, survey_id):
        answers = formbricks.api(
            "GET",
            "/api/v3/responses",
            params={
                "workspaceId": global_preferences_registry.manager()[
                    "forms__formbricks_workspace_id"
                ],
                "surveyId": formbricks.checked(survey_id),
                "filter[finished][eq]": "true",
                "limit": 1,
            },
        )
        if not answers.ok:
            return relay(answers)
        return super().get(request, survey_id, in_use=bool(answers.json()["data"]))

    def post(self, request, survey_id):
        path = f"/api/v3/surveys/{formbricks.checked(survey_id)}"
        page = self.get(request, survey_id)
        if page.status_code == 200 and not page.context_data["in_use"]:
            # Closed, so no response can arrive between the second look and the delete.
            formbricks.api("PATCH", path, json={"status": "paused"})
            page = self.get(request, survey_id)
        if page.status_code != 200 or page.context_data["in_use"]:
            return page
        deleted = formbricks.api("DELETE", path)
        if not deleted.ok:
            return relay(deleted)
        AnswerApprovalHandler.forget(survey=survey_id)
        for record in FormRecord.objects.filter(survey=survey_id):
            # Stock logs nothing unless something is recorded; a deletion hides this line.
            history.write(record, [(InstanceActionType.DELETE, (_("Title"), record.title), [])])
            record.delete()
        messages.success(request, _("Form deleted."))
        return redirect("forms:builder")


class AnswerDeleteView(CustomPermissionRequiredMixin, TemplateResponseMixin, View):
    """Asks before the answers picked on a form's page are deleted, as stock asks for the events picked in its list."""

    permission_required = "forms_plugin.manage_forms"
    template_name = "forms_plugin/answer_confirm_delete.html"

    def post(self, request, survey_id):
        ids = request.POST.getlist("bulk_action")
        form = open_form(survey_id, include_closed=True)
        approved = Consequence.objects.filter(
            slug=AnswerApprovalHandler.slug,
            state=Consequence.States.EXECUTED,
            data__response__in=ids,
        )
        # An approved answer is kept.
        if form is None or approved.exists():
            return HttpResponseForbidden()
        if not request.POST.get("confirm"):
            context = {"ids": ids, "title": form.get("title"), "back": request.POST.get("back", "")}
            return self.render_to_response(context)
        try:
            refused = delete_answers(ids)
        except ValidationError as error:
            messages.error(request, error.message)
        else:
            if refused is not None:
                return relay(refused)
            messages.success(request, _("Response deleted."))
        return redirect(f"{reverse('forms:builder')}#form-{survey_id}-responses")
