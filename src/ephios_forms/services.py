from django.db import transaction
from django.db.models import Q
from django.utils.formats import date_format
from django.utils.translation import gettext_lazy as _

from ephios.core.consequences import (
    ConsequenceError,
    WorkingHoursConsequenceHandler,
    editable_consequences,
)
from ephios.core.models import Consequence


class AnswerApprovalHandler(WorkingHoursConsequenceHandler):
    """A builder answer on a form that needs approval; approving one with hours grants them as stock does."""

    slug = "forms.approve_answer"

    @classmethod
    @transaction.atomic
    def create(cls, user, data):
        from ephios_forms.notifications import FormApprovalRequestedNotification

        consequence = Consequence.objects.create(slug=cls.slug, user=user, data=data)
        if not cls.decides_own(consequence):
            FormApprovalRequestedNotification.send(consequence)
        return consequence

    @classmethod
    def decides_own(cls, consequence):
        """Whether the sender decides these hours themselves, as stock lets them add their own working hours."""
        return bool(
            consequence.data.get("hours")
            and editable_consequences(consequence.user).filter(pk=consequence.pk).exists()
        )

    @classmethod
    def forget(cls, **answers):
        """Drops the requests still waiting for answers that are being deleted."""
        Consequence.objects.filter(
            slug=cls.slug,
            state=Consequence.States.NEEDS_CONFIRMATION,
            **{f"data__{key}": value for key, value in answers.items()},
        ).delete()

    @classmethod
    def execute(cls, consequence):
        from ephios_forms import formbricks
        from ephios_forms.builder import record_of, summary_key

        saved = formbricks.api("GET", f"/api/v3/responses/{consequence.data['response']}")
        saved.raise_for_status()
        record = record_of(saved.json()["data"]) or {}
        if summary_key(record.get("summary")) != consequence.data.get("summary_key"):
            raise ConsequenceError(
                _("The response must be checked and resubmitted before approval.")
            )
        if consequence.data.get("hours"):
            super().execute(consequence)

    @classmethod
    def render(cls, consequence):
        if consequence.data.get("hours"):
            return super().render(consequence)
        return _("{user} submitted {kind} for {title} on {date}").format(
            user=consequence.user.get_full_name(),
            kind=str(consequence.data.get("kind", "")).lower(),
            title=consequence.data.get("title", ""),
            date=date_format(consequence.data.get("date")),
        )

    @classmethod
    def filter_queryset(cls, qs, user):
        if not user.has_perm("forms_plugin.manage_forms"):
            return qs.exclude(slug=cls.slug)
        return super().filter_queryset(qs, user) | qs.filter(
            Q(data__hours=None) | Q(data__hours__isnull=True), slug=cls.slug
        )
