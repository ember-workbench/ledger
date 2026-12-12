"""Mount them with `path("ledger/", include("ledger_django.urls"))`."""

from django.urls import path

from . import views

app_name = "ledger"

urlpatterns = [
    path("commands/<str:id>", views.command, name="command"),
    path("presenters/<str:name>/<str:id>", views.presenter, name="presenter"),
]
