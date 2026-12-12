from django.urls import include, path

from . import views

urlpatterns = [
    path("scribe/", include("scribe_django.urls")),
    path("ledger/", include("ledger_django.urls")),
    path("rewards/views/<str:name>/<str:id>", views.view),
    path("rewards/accounts", views.accounts),
    path("rewards/clock", views.demo_clock),
]
