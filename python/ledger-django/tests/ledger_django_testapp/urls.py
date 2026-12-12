from django.urls import include, path

urlpatterns = [
    path("scribe/", include("scribe_django.urls")),
    path("ledger/", include("ledger_django.urls")),
]
