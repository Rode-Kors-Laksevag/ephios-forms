from datetime import date
from unittest.mock import Mock, patch

from django.contrib.auth.models import Group
from django.contrib.messages import get_messages
from django.test import RequestFactory, TestCase, override_settings
from django.urls import resolve, reverse
from django.utils import formats
from django.utils.dateparse import parse_datetime
from django.utils.timezone import localtime
from dynamic_preferences.registries import global_preferences_registry
from guardian.shortcuts import assign_perm

from ephios.core.consequences import editable_consequences
from ephios.core.models import Consequence, Notification, UserProfile, WorkingHours
from ephios.core.signals import provide_dynamic_settings
from ephios.core.views.settings import (
    SETTINGS_MANAGEMENT_SECTION_KEY,
    get_available_settings_sections,
)

from ephios_forms import formbricks
from ephios_forms.builder import (
    record_of,
    relay_answer,
    stamp,
    summary_key,
)
from ephios_forms.pdf import ResponseExporter
from ephios_forms.services import AnswerApprovalHandler
from ephios_forms.signals import forms_navigation


@override_settings(SECURE_SSL_REDIRECT=False, ALLOWED_HOSTS=["testserver"])
class AnswerAccessTests(TestCase):
    def setUp(self):
        self.preferences = global_preferences_registry.manager()
        self.preferences["forms__formbricks_workspace_id"] = "workspace"
        self.member = UserProfile.objects.create(email="member@example.test", display_name="Member")
        self.manager = UserProfile.objects.create(
            email="manager@example.test", display_name="Manager"
        )
        assign_perm("forms_plugin.submit_forms", self.member)
        assign_perm("forms_plugin.manage_forms", self.manager)
        self.client.force_login(self.member)
        self.form = {"settings": {"allowEdit": True}, "sections": []}

    def listing(self, surveys=(), answers=()):
        with (
            patch("ephios_forms.builder.list_answers", return_value=list(answers)),
            patch(
                "ephios_forms.builder.formbricks.api",
                return_value=Mock(ok=True, json=lambda: {"data": list(surveys)}),
            ) as api,
        ):
            response = self.client.get(
                reverse("forms:builder_responses"), content_type="application/json"
            )
        api.assert_called_once_with("GET", "/api/v1/management/surveys")
        return response

    def test_builder_page_renders_on_stock_ephios(self):
        response = self.client.get(reverse("forms:builder"))
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, 'id="builder-data"')
        self.assertContains(response, 'sortablejs/Sortable.min.js')
        self.assertContains(response, 'forms_plugin/builder.js')

    def test_formbricks_dynamic_preferences_defaults_and_client_calls(self):
        self.assertEqual(self.preferences["forms__formbricks_url"], "")
        self.assertEqual(self.preferences["forms__formbricks_api_key"], "")
        self.assertEqual(self.preferences["forms__formbricks_public_url"], "")

        self.preferences["forms__formbricks_url"] = "https://forms.internal/"
        self.preferences["forms__formbricks_api_key"] = "pref-key"
        self.preferences["forms__formbricks_public_url"] = "https://forms.example.org"

        with patch("ephios_forms.formbricks.requests.request") as request_mock:
            formbricks.api("GET", "/api/v3/surveys")
            request_mock.assert_called_once_with(
                "GET",
                "https://forms.internal/api/v3/surveys",
                headers={"x-api-key": "pref-key"},
                timeout=formbricks.TIMEOUT,
            )

        with patch("ephios_forms.formbricks.requests.request") as request_mock:
            formbricks.client("POST", "/api/v1/client/workspace/storage", json={"ok": True})
            request_mock.assert_called_once_with(
                "POST",
                "https://forms.internal/api/v1/client/workspace/storage",
                headers={"Host": "forms.example.org"},
                timeout=formbricks.TIMEOUT,
                json={"ok": True},
            )

    def test_provide_dynamic_settings_overrides_formbricks_and_hides_duplicate_tab(self):
        overrides = {
            "FORMBRICKS_URL": "https://ext-forms.example.test/",
            "FORMBRICKS_API_KEY": "ext-key",
            "FORMBRICKS_WORKSPACE_ID": "ext-ws",
            "FORMBRICKS_PUBLIC_URL": "https://public.example.test",
            "EXTERNAL_SERVICES_MANAGES_FORMBRICKS": True,
        }

        def provider(sender, name, **kwargs):
            return overrides.get(name)

        provider.__module__ = "ephios_forms.signals"
        provide_dynamic_settings.connect(provider, weak=False)
        try:
            self.assertEqual(formbricks.base_url(), "https://ext-forms.example.test")
            self.assertEqual(formbricks.api_key(), "ext-key")
            self.assertEqual(formbricks.workspace_id(), "ext-ws")
            self.assertEqual(formbricks.public_url(), "https://public.example.test")

            staff = UserProfile.objects.create(
                email="extstaff@example.test", display_name="ExtStaff", is_staff=True
            )
            request = RequestFactory().get(reverse("core:settings_instance"))
            request.resolver_match = resolve(reverse("core:settings_instance"))
            request.user = staff
            sections = get_available_settings_sections(request)
            self.assertNotIn(
                reverse("forms:settings"),
                [item["url"] for item in sections.get(SETTINGS_MANAGEMENT_SECTION_KEY, [])],
            )
        finally:
            provide_dynamic_settings.disconnect(provider)

    def test_navigation_links_depend_on_api_key_and_permissions(self):
        request = RequestFactory().get("/")
        request.user = self.manager
        self.preferences["forms__formbricks_api_key"] = ""
        self.assertEqual(forms_navigation(None, request), [])
        self.preferences["forms__formbricks_api_key"] = "secret-key"
        manager_links = forms_navigation(None, request)
        self.assertEqual(len(manager_links), 2)
        request.user = self.member
        member_links = forms_navigation(None, request)
        self.assertEqual(len(member_links), 1)

    def test_settings_sections_and_forms_settings_view(self):
        settings_url = reverse("forms:settings")

        request = RequestFactory().get(settings_url)
        request.resolver_match = resolve(settings_url)
        request.user = self.manager
        sections = get_available_settings_sections(request)
        self.assertNotIn(
            settings_url,
            [item["url"] for item in sections.get(SETTINGS_MANAGEMENT_SECTION_KEY, [])],
        )

        # Non-staff users cannot access the Forms settings view.
        self.assertEqual(self.client.get(settings_url).status_code, 403)
        self.client.force_login(self.manager)
        self.assertEqual(self.client.get(settings_url).status_code, 403)

        staff = UserProfile.objects.create(
            email="staff@example.test", display_name="Staff", is_staff=True
        )
        request.user = staff
        staff_sections = get_available_settings_sections(request)
        forms_entries = [
            item
            for item in staff_sections.get(SETTINGS_MANAGEMENT_SECTION_KEY, [])
            if item["url"] == settings_url
        ]
        self.assertEqual(len(forms_entries), 1)
        self.assertTrue(forms_entries[0]["active"])

        self.client.force_login(staff)
        page = self.client.get(settings_url)
        self.assertEqual(page.status_code, 200)
        for field in (
            "forms__formbricks_url",
            "forms__formbricks_api_key",
            "forms__formbricks_workspace_id",
            "forms__formbricks_public_url",
        ):
            self.assertContains(page, f'name="{field}"')

        saved = self.client.post(
            settings_url,
            {
                "forms__formbricks_url": "https://formbricks.internal:3000",
                "forms__formbricks_api_key": "saved-api-key",
                "forms__formbricks_workspace_id": "ws-42",
                "forms__formbricks_public_url": "https://forms.example.test",
            },
        )
        self.assertRedirects(saved, settings_url, fetch_redirect_response=False)
        self.assertEqual(
            [str(message) for message in get_messages(saved.wsgi_request)],
            ["Settings saved successfully."],
        )
        manager = global_preferences_registry.manager()
        self.assertEqual(manager["forms__formbricks_url"], "https://formbricks.internal:3000")
        self.assertEqual(manager["forms__formbricks_api_key"], "saved-api-key")
        self.assertEqual(manager["forms__formbricks_workspace_id"], "ws-42")
        self.assertEqual(manager["forms__formbricks_public_url"], "https://forms.example.test")

    def test_members_get_a_closed_form_without_questions_and_never_the_answer_key(self):
        def survey(survey_id, status, workspace="workspace"):
            item = {"id": "q1", "type": "radio", "options": ["A", "B"], "correct": [0]}
            form = {"settings": {"quiz": True}, "sections": [{"questions": [item]}]}
            return {
                "id": survey_id,
                "workspaceId": workspace,
                "status": status,
                "blocks": [{"elements": [{"id": "q1"}]}],
                "metadata": {"ephios": form},
            }

        def surveys():
            return [
                survey("open", "inProgress"),
                survey("s1", "paused"),
                survey("closed", "paused"),
                survey("other", "inProgress", "elsewhere"),
            ]

        data = self.listing(surveys(), [self.stored_answer()]).json()["data"]
        sections = {row["id"]: row["metadata"]["ephios"]["sections"] for row in data["surveys"]}
        self.assertEqual(set(sections), {"open", "s1", "closed"})
        self.assertEqual(sections["closed"], [])
        shown = {"id": "q1", "type": "radio", "options": ["A", "B"], "keyed": True}
        self.assertEqual([sections[name][0]["questions"] for name in ("open", "s1")], [[shown]] * 2)
        self.assertNotIn("blocks", data["surveys"][0])
        self.assertEqual([row["id"] for row in data["responses"]], ["a1"])
        self.client.force_login(self.manager)
        managed = self.listing(surveys()).json()["data"]["surveys"]
        self.assertEqual(
            [
                row["metadata"]["ephios"]["sections"][0]["questions"][0]["correct"]
                for row in managed
            ],
            [[0]] * 3,
        )

    def pending(self, hours=2, **more):
        return AnswerApprovalHandler.create(
            self.member,
            {
                "survey": "s1",
                "response": "a1",
                "hours": hours,
                "date": date(2026, 11, 1),
                "title": "Test",
                "reason": "Test",
                **more,
            },
        )

    def test_a_file_is_found_by_response_question_and_position_and_always_downloads(self):
        self.client.force_login(self.manager)
        url = reverse("forms:builder_files")
        ask = {"response": "a1", "element": "receipt", "index": "0"}
        for stored, status in [
            ("/storage/workspace/private/s1/page--fid--0a1b.html", 200),
            ("/storage/workspace/private/../../api/v1/management/me", 403),
            ("/api/v1/management/me", 403),
        ]:
            answer = {
                **self.stored_answer(),
                "answers": [{"elementId": "receipt", "fileUrls": [stored]}],
            }
            calls = [Mock(ok=True, json=lambda answer=answer: {"data": answer})]
            calls.append(Mock(ok=True, content=b"<script>"))
            with (
                self.subTest(stored=stored),
                patch("ephios_forms.builder.formbricks.api", side_effect=calls) as api,
            ):
                response = self.client.get(url, ask)
                self.assertEqual(response.status_code, status)
                self.assertEqual(api.call_count, 2 if status == 200 else 1)
        self.assertEqual(response.status_code, 403)
        with patch("ephios_forms.builder.formbricks.api") as api:
            self.assertEqual(self.client.get(url, {**ask, "response": "../a1"}).status_code, 403)
            api.assert_not_called()

    def test_an_attachment_is_always_a_download_whatever_the_file_is(self):
        self.client.force_login(self.manager)
        path = "/storage/workspace/private/s1/page--fid--0a1b.html"
        answer = {**self.stored_answer(), "answers": [{"elementId": "receipt", "fileUrls": [path]}]}
        calls = [Mock(ok=True, json=lambda: {"data": answer}), Mock(ok=True, content=b"<script>")]
        with patch("ephios_forms.builder.formbricks.api", side_effect=calls):
            response = self.client.get(
                reverse("forms:builder_files"),
                {"response": "a1", "element": "receipt", "index": "0"},
            )
        self.assertEqual(response.content, b"<script>")
        self.assertEqual(response["Content-Type"], "application/octet-stream")
        self.assertEqual(response["Content-Disposition"], 'attachment; filename="page.html"')

    def test_a_survey_save_passes_only_the_builders_fields_within_this_workspace(self):
        self.client.force_login(self.manager)
        saved = Mock(status_code=200, content=b"{}")
        with patch("ephios_forms.builder.formbricks.api", return_value=saved) as api:
            self.client.patch(
                reverse("forms:builder_survey", args=["s1"]),
                '{"name": "Quiz", "singleUse": {"enabled": false}, "styling": {}}',
                content_type="application/json",
            )
        api.assert_called_once_with(
            "PATCH", "/api/v3/surveys/s1", json={"name": "Quiz", "workspaceId": "workspace"}
        )

    def test_a_form_is_closed_before_its_last_look_and_only_this_workspaces_forms_are_touched(self):
        self.client.force_login(self.manager)
        url = reverse("forms:builder_survey_delete", args=["s1"])
        survey = {"name": "Form", "workspaceId": "workspace"}

        def formbricks(answers, survey=survey):
            def api(method, path, **kwargs):
                calls.append((method, path))
                if path == "/api/v3/responses":
                    # Only a sent-in answer keeps a form from being deleted.
                    self.assertEqual(kwargs["params"]["filter[finished][eq]"], "true")
                data = answers.pop(0) if path == "/api/v3/responses" else survey
                return Mock(ok=True, status_code=200, json=lambda: {"data": data})

            return patch("ephios_forms.views.formbricks.api", side_effect=api)

        calls = []
        with formbricks([[], []]):
            self.assertEqual(self.client.post(url).status_code, 302)
        self.assertEqual([c[0] for c in calls], ["GET", "GET", "PATCH", "GET", "GET", "DELETE"])
        calls = []
        with formbricks([[], [{"id": "a1"}]]):
            self.assertEqual(self.client.post(url).status_code, 200)
        self.assertNotIn("DELETE", [c[0] for c in calls])
        calls = []
        with formbricks([[]], {"name": "Form", "workspaceId": "elsewhere"}):
            self.assertEqual(self.client.post(url).status_code, 403)
        self.assertEqual([c[0] for c in calls], ["GET", "GET"])

    def test_file_download_checks_ownership_and_native_attachment_not_a_known_url(self):
        path = "/storage/workspace/private/s1/receipt.pdf"
        url = reverse("forms:builder_files")
        own = self.stored_answer(files={"receipt": [path]})
        for name, answer in [
            ("another members attachment", {**own, "surveyId": "another-survey"}),
            ("unsigned response", {**own, "embeddedData": []}),
            ("text answer containing file URL", own),
            ("different attachment", own),
            ("malformed attachment value", own),
            ("legacy unverified attachment", self.stored_answer()),
        ]:
            with self.subTest(name=name):
                answer = {**answer, "answers": [{"elementId": "receipt", "fileUrls": [path]}]}
                if name == "text answer containing file URL":
                    answer["answers"] = [{"elementId": "text", "valueText": path}]
                elif name == "different attachment":
                    answer["answers"][0]["fileUrls"] = [path + ".other"]
                elif name == "malformed attachment value":
                    answer["answers"][0]["fileUrls"] = path
                with patch(
                    "ephios_forms.builder.formbricks.api",
                    return_value=Mock(ok=True, json=lambda answer=answer: {"data": answer}),
                ) as api:
                    ask = {"response": "a1", "element": "receipt", "index": "0"}
                    self.assertEqual(self.client.get(url, ask).status_code, 403)
                    api.assert_called_once_with("GET", "/api/v3/responses/a1")

    def test_only_stock_working_hours_authority_can_approve_hours(self):
        hours = self.pending()
        expense = self.pending(hours=None)
        self.assertNotIn(hours, editable_consequences(self.manager))
        self.assertIn(expense, editable_consequences(self.manager))
        self.client.force_login(self.manager)
        with patch("ephios_forms.formbricks.api") as api:
            self.assertEqual(
                self.client.post(
                    reverse("core:consequence_edit", args=[hours.pk]), {"action": "confirm"}
                ).status_code,
                404,
            )
            api.assert_not_called()
        group = Group.objects.create(name="Respondents")
        self.member.groups.add(group)
        assign_perm("core.decide_workinghours_for_group", self.manager, group)
        self.assertIn(hours, editable_consequences(self.manager))

    def test_hours_the_sender_decides_themselves_are_granted_as_they_are_sent(self):
        answer = self.stored_answer()
        key = summary_key(record_of(answer)["summary"])
        group = Group.objects.create(name="Respondents")
        self.member.groups.add(group)
        assign_perm("forms_plugin.manage_forms", self.member)
        assign_perm("core.decide_workinghours_for_group", self.member, group)
        for hours, state in [(None, "needs_confirmation"), (2, "executed")]:
            with (
                self.subTest(hours=hours),
                patch(
                    "ephios_forms.builder.formbricks.api",
                    return_value=Mock(ok=True, json=lambda: {"data": answer}),
                ),
            ):
                request = self.pending(hours, summary_key=key)
                relay_answer(answer, self.form)
                request.refresh_from_db()
                self.assertEqual(request.state, state)
                asked = Notification.objects.filter(data__consequence_id=request.pk)
                self.assertEqual(asked.exists(), not hours)
                request.delete()
        self.assertEqual(WorkingHours.objects.get().user, self.member)

    def opened(self):
        survey = {
            "workspaceId": "workspace",
            "metadata": {"ephios": {**self.form, "title": "Report"}},
        }
        return Mock(ok=True, status_code=200, json=lambda: {"data": survey})

    def test_members_never_delete_a_response_and_nobody_an_approved_one(self):
        Consequence.objects.filter(pk=self.pending().pk).update(state=Consequence.States.EXECUTED)
        url = reverse("forms:builder_responses_delete", args=["s1"])
        for user, ids in [(self.member, ["a2"]), (self.manager, ["a2", "a1"])]:
            self.client.force_login(user)
            with (
                self.subTest(user=user.email),
                patch("ephios_forms.builder.formbricks.api", return_value=self.opened()) as api,
            ):
                response = self.client.post(url, {"bulk_action": ids, "confirm": "true"})
                self.assertEqual(response.status_code, 403)
                self.assertNotIn("POST", [call.args[0] for call in api.call_args_list])

    def test_answers_are_deleted_only_after_the_confirm_page_as_stock_asks_for_events(self):
        self.client.force_login(self.manager)
        self.pending()
        url = reverse("forms:builder_responses_delete", args=["s1"])
        picked = {"bulk_action": ["a1", "a2"], "back": "#form-s1-responses"}
        self.assertEqual(self.client.get(url).status_code, 405)
        with patch("ephios_forms.builder.formbricks.api", return_value=self.opened()) as api:
            page = self.client.post(url, picked)
        api.assert_called_once_with("GET", "/api/v3/surveys/s1")
        self.assertContains(page, 'Are you sure you want to delete 2 responses from "Report"?')
        for answer in picked["bulk_action"]:
            field = f'<input type="hidden" name="bulk_action" value="{answer}">'
            self.assertContains(page, field, html=True)
        self.assertContains(page, f'href="{reverse("forms:builder")}#form-s1-responses"')
        self.assertTrue(Consequence.objects.exists())
        deleted = Mock(ok=True, json=lambda: {"data": {"deleted": 2}})
        with patch(
            "ephios_forms.builder.formbricks.api", side_effect=[self.opened(), deleted]
        ) as api:
            done = self.client.post(url, {**picked, "confirm": "true"})
        self.assertRedirects(
            done, f"{reverse('forms:builder')}#form-s1-responses", fetch_redirect_response=False
        )
        self.assertEqual(api.call_args.args[1], "/api/v3/responses/batch-delete")
        self.assertEqual(api.call_args.kwargs["json"], {"ids": ["a1", "a2"]})
        self.assertFalse(Consequence.objects.exists())

    def test_the_confirm_page_leads_back_to_the_page_the_delete_was_asked_on(self):
        self.client.force_login(self.manager)
        url = reverse("forms:builder_responses_delete", args=["s1"])
        for back in ("#answer-a1", "#form-s1-responses"):
            with (
                self.subTest(back=back),
                patch("ephios_forms.builder.formbricks.api", return_value=self.opened()),
            ):
                page = self.client.post(url, {"bulk_action": ["a1"], "back": back})
                self.assertContains(
                    page, 'Are you sure you want to delete 1 response from "Report"?'
                )
                self.assertContains(page, f'href="{reverse("forms:builder")}{back}"')

    def test_a_listed_answer_carries_its_row_of_stocks_event_list(self):
        self.form.update(title="Report")
        survey = {
            "id": "s1",
            "workspaceId": "workspace",
            "status": "inProgress",
            "metadata": {"ephios": self.form},
        }
        answer = self.stored_answer()
        row = self.listing([survey], [answer]).json()["data"]["responses"][0]["row"]
        sent = localtime(parse_datetime(answer["createdAt"]))
        self.assertInHTML('<h5 class="mb-0 text-break">Report</h5>', row)
        self.assertInHTML('<span class="w-100 text-body-secondary text-break">Member</span>', row)
        self.assertInHTML('<span class="badge badge-eventtype text-bg-info">Form</span>', row)
        self.assertInHTML('<span class="badge bg-light text-dark">0 attachments</span>', row)
        self.assertIn('href="#answer-a1"', row)
        self.assertIn(formats.date_format(sent, "SHORT_DATE_FORMAT"), row)
        self.assertIn(formats.time_format(sent), row)
        self.assertNotIn("bulk_action", row)

    def test_a_pdf_holds_a_members_own_response_and_never_another_members(self):
        survey = {"workspaceId": "workspace", "metadata": {"ephios": self.form}}
        own = self.stored_answer()
        for answer, status in [(own, 200), ({**own, "surveyId": "another"}, 403)]:
            calls = [
                Mock(ok=True, json=lambda answer=answer: {"data": answer}),
                Mock(ok=True, status_code=200, json=lambda: {"data": survey}),
            ]
            with (
                self.subTest(status=status),
                patch("ephios_forms.builder.formbricks.api", side_effect=calls),
            ):
                response = self.client.get(reverse("forms:builder_response_pdf", args=["a1"]))
                self.assertEqual(response.status_code, status)
        self.assertEqual(response.status_code, 403)

    def test_a_pdf_names_a_removed_question_and_splits_an_answer_longer_than_a_page(self):
        asked = {**self.form, "sections": [{"questions": [{"id": "q1", "label": "Why?"}]}]}
        body = {"surveyId": "s1", "data": {"q1": "x"}}
        stamp(body, self.member, asked)
        gone = {"key": "q1", "rawValue": "word " * 2000, "reason": "elementNotInSurvey"}
        answer = {
            **self.stored_answer(),
            "unresolved": [gone],
            "embeddedData": [{"key": "ephios", "value": body["embeddedData"]["ephios"]}],
        }
        exporter = ResponseExporter(self.form, [answer])
        self.assertEqual(exporter.get_story()[-1]._cellvalues[-1][0].text, "Why?")
        self.assertEqual(exporter.get_pdf().status_code, 200)

    def stored_answer(self, files=None):
        body = {"surveyId": "s1", "data": {}}
        stamp(body, self.member, self.form, files=files)
        return {
            "id": "a1",
            "surveyId": "s1",
            "createdAt": "2026-11-01T10:00:00Z",
            "answers": [],
            "embeddedData": [{"key": "ephios", "value": body["embeddedData"]["ephios"]}],
        }

    def test_an_edited_answer_asks_anew_so_approving_the_old_request_finds_nothing(self):
        self.form["settings"]["approval"] = True
        answer = self.stored_answer()
        old = self.pending(hours=None)
        with (
            patch("ephios_forms.builder.open_form", return_value=self.form),
            patch(
                "ephios_forms.builder.formbricks.api",
                return_value=Mock(ok=True, json=lambda: {"data": answer}),
            ),
        ):
            edited = self.client.patch(
                reverse("forms:builder_response", args=["a1"]),
                {"data": {}},
                content_type="application/json",
            )
        self.assertEqual(edited.status_code, 200)
        asked = Consequence.objects.get()
        self.assertNotEqual(asked.pk, old.pk)
        self.assertEqual(asked.state, Consequence.States.NEEDS_CONFIRMATION)
        self.assertTrue(Notification.objects.filter(data__consequence_id=asked.pk).exists())
        self.client.force_login(self.manager)
        with patch("ephios_forms.formbricks.api") as api:
            stale = self.client.post(
                reverse("core:consequence_edit", args=[old.pk]), {"action": "confirm"}
            )
            api.assert_not_called()
        self.assertEqual(stale.status_code, 404)

    def test_failed_approval_can_be_corrected_and_resubmitted_while_decided_stays_locked(self):
        self.form["settings"]["approval"] = True
        answer = self.stored_answer()
        for state, expected_status in (
            (Consequence.States.EXECUTED, 403),
            (Consequence.States.DENIED, 403),
            (Consequence.States.FAILED, 200),
        ):
            with self.subTest(state=state):
                Consequence.objects.all().delete()
                old = self.pending(hours=None)
                Consequence.objects.filter(pk=old.pk).update(state=state)
                with (
                    patch("ephios_forms.builder.open_form", return_value=self.form),
                    patch(
                        "ephios_forms.builder.formbricks.api",
                        return_value=Mock(ok=True, json=lambda: {"data": answer}),
                    ),
                ):
                    edited = self.client.patch(
                        reverse("forms:builder_response", args=["a1"]),
                        {"data": {}},
                        content_type="application/json",
                    )
                self.assertEqual(edited.status_code, expected_status)
                if expected_status == 200:
                    asked = Consequence.objects.get()
                    self.assertNotEqual(asked.pk, old.pk)
                    self.assertEqual(asked.state, Consequence.States.NEEDS_CONFIRMATION)

    def test_editors_get_the_contact_address_a_member_holds_now(self):
        self.member.email = "contact@example.test"
        self.member.save()
        self.client.force_login(self.manager)
        rows = self.listing(answers=[self.stored_answer()]).json()["data"]["responses"]
        self.assertEqual(rows[0]["email"], "contact@example.test")
