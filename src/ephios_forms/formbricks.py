"""Calls to a self-hosted Formbricks instance, which stores, validates and queries forms and answers."""

from urllib.parse import urlparse

import requests
from django.core.exceptions import PermissionDenied
from dynamic_preferences.registries import global_preferences_registry

from ephios.core.signals import provide_dynamic_settings

TIMEOUT = 15


def _dynamic_setting(name):
    for __, result in provide_dynamic_settings.send(None, name=name):
        if result is not None:
            return result
    return None


def _setting(dynamic_name, pref_key):
    value = _dynamic_setting(dynamic_name)
    if value is not None:
        return str(value).strip()
    return (global_preferences_registry.manager().get(pref_key, no_cache=True) or "").strip()


def base_url():
    return _setting("FORMBRICKS_URL", "forms__formbricks_url").rstrip("/")


def api_key():
    return _setting("FORMBRICKS_API_KEY", "forms__formbricks_api_key")


def workspace_id():
    return _setting("FORMBRICKS_WORKSPACE_ID", "forms__formbricks_workspace_id")


def public_url():
    return _setting("FORMBRICKS_PUBLIC_URL", "forms__formbricks_public_url")


def managed_externally():
    return bool(_dynamic_setting("EXTERNAL_SERVICES_MANAGES_FORMBRICKS"))


def checked(ident):
    """An id on its way into a Formbricks path: letters and digits only, as Formbricks' own ids are."""
    if not isinstance(ident, str) or not ident.isalnum():
        raise PermissionDenied
    return ident


def api(method, path, headers=None, **kwargs):
    """A Formbricks API call, with ephios' API key unless other headers are given; the response is returned as is."""
    return requests.request(
        method,
        f"{base_url()}{path}",
        headers={"x-api-key": api_key()} if headers is None else headers,
        timeout=TIMEOUT,
        **kwargs,
    )


def client(method, path, **kwargs):
    """A Formbricks client API call over the internal address; with a public address set, Formbricks
    answers these only under that host name."""
    host = urlparse(public_url()).netloc
    return api(method, path, {"Host": host} if host else {}, **kwargs)
