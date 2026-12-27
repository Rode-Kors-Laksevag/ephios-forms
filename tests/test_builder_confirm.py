from datetime import date
from unittest.mock import Mock, patch

from django.contrib.messages import get_messages
from django.test import TestCase, override_settings
from django.urls import reverse
from dynamic_preferences.registries import global_preferences_registry
from guardian.shortcuts import assign_perm

from ephios.core.models import Consequence, UserProfile

from ephios_forms.services import AnswerApprovalHandler


@override_settings(SECURE_SSL_REDIRECT=False, ALLOWED_HOSTS=["testserver"])
class BuilderConfirmPageTests(TestCase):
    def setUp(self):
        global_preferences_registry.manager()["forms__formbricks_workspace_id"] = "workspace"
        editor = UserProfile.objects.create(email="editor@example.test", display_name="Editor")
        self.editor = editor
        assign_perm("forms_plugin.manage_forms", editor)
        self.client.force_login(editor)

    def formbricks(self, answers=(), refused=None):
        """Formbricks naming the form and listing these answers; it refuses one method when told to."""
        survey = {"name": "Vaktønsker", "workspaceId": "workspace"}

        def reply(method, path, **kwargs):
            if method == refused:
                return Mock(ok=False, status_code=503, content=b"{}")
            data = list(answers) if path == "/api/v3/responses" else survey
            return Mock(ok=True, json=lambda: {"data": data})

        return patch("ephios_forms.views.formbricks.api", side_effect=reply)

    def delete_answers(self, ids):
        with patch("ephios_forms.views.open_form", return_value={"title": "Vaktønsker"}):
            return self.client.post(
                reverse("forms:builder_responses_delete", args=["s1"]),
                {"bulk_action": ids, "confirm": "true"},
            )

    def test_deleting_a_form_asks_on_the_confirm_page_first(self):
        url = reverse("forms:builder_survey_delete", args=["s1"])
        with self.formbricks() as api:
            self.assertContains(self.client.get(url), "Are you sure you want to delete Vaktønsker?")
            self.assertRedirects(
                self.client.post(url), reverse("forms:builder"), fetch_redirect_response=False
            )
        self.assertEqual(api.call_args_list[-1].args, ("DELETE", "/api/v3/surveys/s1"))

    def test_a_form_that_holds_a_response_is_archived_not_deleted(self):
        url = reverse("forms:builder_survey_delete", args=["s1"])
        with self.formbricks(answers=[{"id": "a1"}]) as api:
            for page in (self.client.get(url), self.client.post(url)):
                self.assertContains(page, "You can still archive it.")
                self.assertNotContains(page, "btn-danger")
        self.assertNotIn("DELETE", [call.args[0] for call in api.call_args_list])

    def test_archiving_and_unarchiving_ask_on_the_confirm_page_first(self):
        for name, action, verb, done in [
            ("builder_survey_archive", "archive", "archive", "Form archived."),
            ("builder_survey_unarchive", "unarchive", "restore", "Form unarchived."),
        ]:
            url = reverse(f"forms:{name}", args=["s1"])
            with self.subTest(action=action), self.formbricks() as api:
                page = self.client.get(url)
                self.assertContains(page, f"{action.capitalize()} form")
                self.assertContains(page, f"Are you sure you want to {action} the form Vaktønsker?")
                self.assertEqual(
                    "deleted after 30 days" in page.content.decode(), verb == "archive"
                )
                self.assertEqual(len(api.call_args_list), 1)
                saved = self.client.post(url)
                self.assertRedirects(saved, reverse("forms:builder"), fetch_redirect_response=False)
                self.assertEqual(
                    api.call_args_list[-1].args, ("POST", f"/api/v3/surveys/s1/{verb}")
                )
                self.assertEqual([str(m) for m in get_messages(saved.wsgi_request)], [done])

    def test_deleting_selected_responses_deletes_them_a_hundred_at_a_time(self):
        ids = [f"a{i}" for i in range(150)]
        with patch(
            "ephios_forms.builder.formbricks.api",
            side_effect=lambda *args, **kwargs: Mock(
                ok=True, json=lambda: {"data": {"deleted": len(kwargs["json"]["ids"])}}
            ),
        ) as api:
            response = self.delete_answers(ids)
        self.assertEqual(response.status_code, 302)
        self.assertEqual(
            [len(call.kwargs["json"]["ids"]) for call in api.call_args_list], [100, 50]
        )
        self.assertEqual(
            [pk for call in api.call_args_list for pk in call.kwargs["json"]["ids"]], ids
        )

    def test_members_without_form_management_cannot_delete_or_archive(self):
        member = UserProfile.objects.create(email="member@example.test")
        assign_perm("forms_plugin.submit_forms", member)
        self.client.force_login(member)
        for name in ("delete", "archive", "unarchive"):
            url = reverse(f"forms:builder_survey_{name}", args=["s1"])
            self.assertEqual(self.client.post(url).status_code, 403)
        self.assertEqual(self.delete_answers(["a1"]).status_code, 403)

    def test_a_failed_form_delete_keeps_pending_approvals(self):
        pending = Consequence.objects.create(
            slug=AnswerApprovalHandler.slug,
            user=self.editor,
            data={"survey": "s1", "response": "a1", "date": date(2026, 11, 1)},
        )
        with self.formbricks(refused="DELETE"):
            response = self.client.post(reverse("forms:builder_survey_delete", args=["s1"]))
        self.assertEqual(response.status_code, 503)
        self.assertTrue(Consequence.objects.filter(pk=pending.pk).exists())

    def test_a_partial_batch_delete_only_forgets_confirmed_deletions(self):
        ids = [f"a{i}" for i in range(101)]
        Consequence.objects.bulk_create([
            Consequence(
                slug=AnswerApprovalHandler.slug,
                user=self.editor,
                data={"survey": "s1", "response": value, "date": date(2026, 11, 1)},
            )
            for value in ids
        ])
        refused = Mock(ok=False, status_code=503, content=b"{}")
        with patch(
            "ephios_forms.builder.formbricks.api",
            side_effect=[Mock(ok=True, json=lambda: {"data": {"deleted": 100}}), refused],
        ):
            response = self.delete_answers(ids)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            list(Consequence.objects.values_list("data__response", flat=True)), ["a100"]
        )

    def test_a_successful_shortfall_keeps_approvals_for_retained_responses(self):
        for removed in ([], ["a1"]):
            with self.subTest(removed=removed):
                Consequence.objects.all().delete()
                for response_id in ("a1", "a2"):
                    AnswerApprovalHandler.create(
                        self.editor, {"response": response_id, "date": date(2026, 11, 1)}
                    )
                with patch(
                    "ephios_forms.builder.formbricks.api",
                    return_value=Mock(
                        ok=True,
                        json=lambda removed=removed: {
                            "data": {"deleted": len(removed), "deletedIds": removed}
                        },
                    ),
                ):
                    response = self.delete_answers(["a1", "a2"])
                self.assertIn(
                    "Some responses could not be deleted. Reload the response list.",
                    [str(message) for message in get_messages(response.wsgi_request)],
                )
                self.assertEqual(
                    set(Consequence.objects.values_list("data__response", flat=True)),
                    {"a1", "a2"} - set(removed),
                )

    def test_a_transport_error_keeps_the_unconfirmed_batch(self):
        import requests

        from ephios_forms.builder import delete_answers

        pending = Consequence.objects.create(
            slug=AnswerApprovalHandler.slug,
            user=self.editor,
            data={"response": "a1", "date": date(2026, 11, 1)},
        )
        with (
            patch("ephios_forms.builder.formbricks.api", side_effect=requests.Timeout),
            self.assertRaises(requests.Timeout),
        ):
            delete_answers(["a1"])
        self.assertTrue(Consequence.objects.filter(pk=pending.pk).exists())
