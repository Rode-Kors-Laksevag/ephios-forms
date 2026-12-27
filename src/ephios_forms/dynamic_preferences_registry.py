from django.utils.translation import gettext_lazy as _
from dynamic_preferences.preferences import Section
from dynamic_preferences.registries import global_preferences_registry
from dynamic_preferences.types import StringPreference

forms_global_section = Section("forms", verbose_name=_("Forms"))


@global_preferences_registry.register
class FormbricksUrlPreference(StringPreference):
    name = "formbricks_url"
    verbose_name = _("Formbricks URL")
    help_text = _("Base URL for the internal Formbricks management and client API.")
    section = forms_global_section
    default = "http://formbricks:3000"
    required = False


@global_preferences_registry.register
class FormbricksApiKeyPreference(StringPreference):
    name = "formbricks_api_key"
    verbose_name = _("Formbricks API key")
    help_text = _(
        "Formbricks API key with manage access to the configured workspace. "
        "When empty, forms links are hidden from navigation menus."
    )
    section = forms_global_section
    default = ""
    required = False


@global_preferences_registry.register
class FormbricksWorkspaceIdPreference(StringPreference):
    name = "formbricks_workspace_id"
    verbose_name = _("Formbricks workspace ID")
    help_text = _("Formbricks workspace ID scoping surveys, responses, and private storage.")
    section = forms_global_section
    default = ""
    required = False


@global_preferences_registry.register
class FormbricksPublicUrlPreference(StringPreference):
    name = "formbricks_public_url"
    verbose_name = _("Formbricks public URL")
    help_text = _(
        "Optional public base URL matching Formbricks' PUBLIC_URL, used for public non-quiz "
        "form links and client API Host routing. Leave empty to disable public links."
    )
    section = forms_global_section
    default = ""
    required = False
