from datetime import date
from urllib.parse import quote

from django.urls import reverse
from django.utils.translation import gettext_lazy as _

from ephios.core.consequences import editable_consequences
from ephios.core.models import Consequence, Notification
from ephios.core.services.notifications.types import AbstractNotificationHandler
from ephios.core.templatetags.settings_extras import make_absolute
from ephios.extra.permissions import ObjectSupportingModelBackend


def _format_date(value):
    value = value if isinstance(value, date) else date.fromisoformat(str(value)[:10])
    return f"{value:%d.%m.%Y}"


def _request_parts(consequence):
    data = consequence.data
    title = data.get("title") or str(consequence)
    dated = [(_("Date"), _format_date(data["date"]))] if data.get("date") else []
    return (
        title,
        [(_("Request"), data.get("kind", "")), (_("Title"), title), *dated],
    )


class FormApprovalRequestedNotification(AbstractNotificationHandler):
    slug = "forms_approval_requested"
    title = _("A form response is waiting for approval")

    @classmethod
    def recipients(cls, consequence):
        # Use the same authority as the approval queue, including group-scoped hours.
        managers = ObjectSupportingModelBackend().with_perm("forms_plugin.manage_forms")
        if not consequence.data.get("hours"):
            return list(managers)
        return [
            user
            for user in managers
            if editable_consequences(user).filter(pk=consequence.pk).exists()
        ]

    @classmethod
    def send(cls, consequence):
        Notification.objects.bulk_create([
            Notification(
                slug=cls.slug,
                user=user,
                data={"consequence_id": consequence.pk, "acting_user": consequence.user_id},
            )
            for user in cls.recipients(consequence)
        ])

    @classmethod
    def _get_consequence(cls, notification):
        # Obsolete notifications still render in the notification list and detail views.
        if not notification.user_id:
            return None
        return (
            editable_consequences(notification.user)
            .filter(pk=notification.data["consequence_id"])
            .first()
        )

    @classmethod
    def is_obsolete(cls, notification):
        consequence = cls._get_consequence(notification)
        return consequence is None or consequence.state != Consequence.States.NEEDS_CONFIRMATION

    @classmethod
    def get_subject(cls, notification):
        consequence = cls._get_consequence(notification)
        if consequence is None:
            return _("This approval request is no longer available.")
        return _("Approval requested: {title}").format(title=_request_parts(consequence)[0])

    @classmethod
    def get_body(cls, notification):
        consequence = cls._get_consequence(notification)
        if consequence is None:
            return ""
        return _("{member} submitted a form response for your approval.").format(
            member=consequence.user.get_full_name()
        )

    @classmethod
    def get_rows(cls, notification):
        consequence = cls._get_consequence(notification)
        if consequence is None:
            return []
        return [(_("Member"), consequence.user.get_full_name()), *_request_parts(consequence)[1]]

    @classmethod
    def get_actions(cls, notification):
        consequence = cls._get_consequence(notification)
        if consequence is None:
            return []
        response = quote(consequence.data["response"], safe="")
        return [
            (
                str(_("View response")),
                make_absolute(f"{reverse('forms:builder')}#answer-{response}"),
            ),
            (str(_("Review requests")), make_absolute(reverse("core:home"))),
        ]
