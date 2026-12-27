from django.db import models
from django.utils.translation import gettext_lazy as _

from ephios.modellogging.log import BaseLogConfig, log


@log(BaseLogConfig())  # without recorders of its own: history.write adds them, an entry at a time
class FormRecord(models.Model):
    """A Formbricks form's row in ephios: the plugin's two permissions and, as for an event, the edit history."""

    survey = models.CharField(max_length=32, unique=True)
    title = models.CharField(_("title"), max_length=255)
    # The form as the builder last saved it, which its next save is compared with; empty until then.
    form = models.JSONField(null=True)

    class Meta:
        verbose_name = _("Form")
        verbose_name_plural = _("Forms")
        default_permissions = ()
        permissions = [
            ("submit_forms", "Can submit own forms"),
            ("manage_forms", "Can manage all forms"),
        ]

    def __str__(self):
        return self.title
