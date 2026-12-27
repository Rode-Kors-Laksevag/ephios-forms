from django.utils.translation import gettext_lazy as _

from ephios.core.plugins import PluginConfig


class PluginApp(PluginConfig):
    name = "ephios_forms"
    label = "forms_plugin"

    class EphiosPluginMeta:
        name = _("Forms")
        author = "Laksevåg Røde Kors"
        description = _("This plugin lets you create, submit and manage forms.")

    def ready(self):
        from . import signals  # noqa
