from datetime import date

from django.contrib.auth.models import Group
from django.test import TestCase, override_settings
from django.urls import reverse
from guardian.shortcuts import assign_perm, remove_perm

from ephios.core.models import Notification, UserProfile

from ephios_forms.notifications import FormApprovalRequestedNotification
from ephios_forms.services import AnswerApprovalHandler


class FormNotificationTests(TestCase):
    def setUp(self):
        self.member = UserProfile.objects.create(email="member@example.test", display_name="Member")
        self.manager = UserProfile.objects.create(
            email="manager@example.test", display_name="Manager"
        )
        assign_perm("forms_plugin.manage_forms", self.manager)
        self.group = Group.objects.create(name="Members")
        self.member.groups.add(self.group)

    def approval(self, hours=None, response="answer-1"):
        return AnswerApprovalHandler.create(
            self.member,
            {
                "response": response,
                "survey": "survey-1",
                "title": "Expense claim",
                "kind": "Form",
                "reason": "Expense claim",
                "hours": hours,
                "date": date(2026, 11, 1),
            },
        )

    def requests(self, consequence):
        return Notification.objects.filter(
            slug=FormApprovalRequestedNotification.slug, data__consequence_id=consequence.pk
        )

    @override_settings(SECURE_SSL_REDIRECT=False, ALLOWED_HOSTS=["testserver"])
    def test_old_requests_do_not_reveal_current_details_after_permission_loss(self):
        consequence = self.approval()
        notification = self.requests(consequence).get()
        self.assertEqual(
            FormApprovalRequestedNotification.get_subject(notification),
            "Approval requested: Expense claim",
        )
        self.assertEqual(
            FormApprovalRequestedNotification.get_rows(notification),
            [
                ("Member", "Member"),
                ("Request", "Form"),
                ("Title", "Expense claim"),
                ("Date", "01.11.2026"),
            ],
        )

        self.client.force_login(self.manager)
        remove_perm("forms_plugin.manage_forms", self.manager)
        consequence.data["title"] = "Private corrected expense"
        consequence.save()
        self.member.display_name = "Private corrected member"
        self.member.save()

        for url in (
            reverse("core:notification_list"),
            reverse("core:notification_detail", kwargs={"pk": notification.pk}),
        ):
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200)
                self.assertNotContains(response, "Private corrected expense")
                self.assertNotContains(response, "Private corrected member")
                self.assertNotContains(response, "#answer-answer-1")
                self.assertContains(response, "This approval request is no longer available.")
        # Reload so Django's cached permissions on notification.user reflect remove_perm.
        notification = self.requests(consequence).get()
        self.assertEqual(FormApprovalRequestedNotification.get_rows(notification), [])
