from django.dispatch import receiver
from django.urls import reverse
from django.utils.translation import gettext_lazy as _

from ephios.core.context import NAV_USERPROFILE_KEY
from ephios.core.signals import (
    nav_link,
    register_consequence_handlers,
    register_group_permission_fields,
    register_notification_types,
)
from ephios.extra.permissions import PermissionField

from ephios_forms import formbricks
from ephios_forms.notifications import FormApprovalRequestedNotification
from ephios_forms.services import AnswerApprovalHandler


@receiver(register_consequence_handlers, dispatch_uid="ephios_forms.consequence_handlers")
def consequence_handlers(sender, **kwargs):
    return [AnswerApprovalHandler]


@receiver(register_notification_types, dispatch_uid="ephios_forms.notification_types")
def notification_types(sender, **kwargs):
    return [FormApprovalRequestedNotification]


@receiver(nav_link, dispatch_uid="ephios_forms.nav_link")
def forms_navigation(sender, request, **kwargs):
    # A site without a Formbricks key has no forms to show.
    manage = request.user.has_perm("forms_plugin.manage_forms")
    if not formbricks.get_formbricks_setting("FORMBRICKS_API_KEY") or not (
        manage or request.user.has_perm("forms_plugin.submit_forms")
    ):
        return []
    links = [
        {
            "label": _("My forms"),
            "url": f"{reverse('forms:builder')}#my-answers",
            "group": NAV_USERPROFILE_KEY,
            "active": False,
        }
    ]
    if manage:
        links.append({
            "label": _("Forms"),
            "url": reverse("forms:builder"),
            "active": request.resolver_match and request.resolver_match.url_name == "builder",
            "group": _("Management"),
        })
    return links


@receiver(register_group_permission_fields, dispatch_uid="ephios_forms.permissions")
def group_permission_fields(sender, **kwargs):
    return [
        (
            "submit_forms",
            PermissionField(
                label=_("Submit forms"),
                help_text=_("Can register and edit their own forms."),
                permissions=["forms_plugin.submit_forms"],
            ),
        ),
        (
            "manage_forms",
            PermissionField(
                label=_("Manage forms"),
                help_text=_("Can read, register, edit and archive forms."),
                permissions=["forms_plugin.manage_forms"],
            ),
        ),
    ]
