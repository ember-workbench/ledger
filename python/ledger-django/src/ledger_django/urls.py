"""Mount them with `path("ledger/", include("ledger_django.urls"))`."""

from django.urls import path

from . import views

app_name = "ledger"

urlpatterns = [
    path("commands/<str:id>", views.command, name="command"),
    path("presenters/<str:name>/<str:id>", views.presenter, name="presenter"),
    path("inspect/categories/<str:category>", views.inspect_category, name="inspect_category"),
    path("inspect/streams/<str:name>", views.inspect_stream, name="inspect_stream"),
]
