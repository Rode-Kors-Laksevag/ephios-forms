from django.dispatch import receiver
from django.urls import reverse
from django.utils.translation import gettext_lazy as _
from dynamic_preferences.registries import global_preferences_registry

from ephios.core.context import NAV_USERPROFILE_KEY
from ephios.core.signals import (
    nav_link,
    register_consequence_handlers,
    register_group_permission_fields,
    register_notification_types,
    settings_sections,
)
from ephios.core.views.settings import SETTINGS_MANAGEMENT_SECTION_KEY
from ephios.extra.permissions import PermissionField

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
    if not global_preferences_registry.manager()["forms__formbricks_api_key"] or not (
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
            "active": bool(
                request.resolver_match
                and request.resolver_match.app_name == "forms"
                and request.resolver_match.url_name == "builder"
            ),
            "group": _("Management"),
        })
    return links


@receiver(settings_sections, dispatch_uid="ephios_forms.settings_sections")
def forms_settings_section(sender, request, **kwargs):
    return (
        [
            {
                "label": _("Forms"),
                "url": reverse("forms:settings"),
                "active": bool(
                    request.resolver_match
                    and request.resolver_match.app_name == "forms"
                    and request.resolver_match.url_name == "settings"
                ),
                "group": SETTINGS_MANAGEMENT_SECTION_KEY,
            }
        ]
        if request.user.is_staff
        else []
    )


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
