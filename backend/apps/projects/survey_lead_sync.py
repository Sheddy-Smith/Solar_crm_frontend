"""Keep Lead.site_survey.status in sync with Project SiteSurvey (canonical form)."""
from __future__ import annotations

ALLOWED_STATUSES = {'Pending', 'In Progress', 'Completed'}


def normalize_survey_status(raw) -> str:
    value = str(raw or '').strip()
    if value == 'Draft':
        return 'Pending'
    if value in ALLOWED_STATUSES:
        return value
    return 'Pending'


def _clip_coord(value) -> str:
    return (str(value or '').strip())[:20]


def sync_lead_site_survey_from_project_survey(survey) -> None:
    """Upsert LeadSiteSurvey from a Project SiteSurvey, keyed by project.lead_id.

    Never wipe non-empty LeadSiteSurvey / Lead GPS with empty project GPS —
    draft saves without coordinates used to flip location back to incomplete.
    """
    project = getattr(survey, 'project', None)
    lead_id = getattr(project, 'lead_id', None) if project is not None else None
    if not lead_id:
        return

    from apps.leads.models import Lead, LeadSiteSurvey

    status = normalize_survey_status(getattr(survey, 'status', None))
    survey_lat = _clip_coord(getattr(survey, 'latitude', None))
    survey_lng = _clip_coord(getattr(survey, 'longitude', None))
    defaults = {
        'status': status,
        'survey_date': getattr(survey, 'survey_date', None),
        'latitude': survey_lat,
        'longitude': survey_lng,
        'surveyed_by_id': getattr(survey, 'surveyed_by_id', None),
    }
    lead_survey, created = LeadSiteSurvey.objects.get_or_create(
        lead_id=lead_id,
        defaults=defaults,
    )
    if not created:
        update_fields = []
        for field, value in defaults.items():
            # Preserve existing GPS when project survey payload omits coordinates.
            if field in ('latitude', 'longitude') and not value:
                continue
            if getattr(lead_survey, field) != value:
                setattr(lead_survey, field, value)
                update_fields.append(field)
        if update_fields:
            lead_survey.save(update_fields=update_fields + ['updated_at'])

    # Keep Lead.latitude / longitude aligned when survey GPS is present.
    if survey_lat or survey_lng:
        lead = Lead.objects.filter(pk=lead_id).only('id', 'latitude', 'longitude').first()
        if lead:
            lead_updates = []
            if survey_lat and lead.latitude != survey_lat:
                lead.latitude = survey_lat
                lead_updates.append('latitude')
            if survey_lng and lead.longitude != survey_lng:
                lead.longitude = survey_lng
                lead_updates.append('longitude')
            if lead_updates:
                lead.save(update_fields=lead_updates + ['updated_at'])


def sync_survey_location_from_lead(lead) -> None:
    """Push Lead GPS into LeadSiteSurvey + Project SiteSurvey when Edit Lead saves location."""
    if lead is None or not getattr(lead, 'id', None):
        return

    lat = _clip_coord(getattr(lead, 'latitude', None))
    lng = _clip_coord(getattr(lead, 'longitude', None))
    if not lat and not lng:
        return

    from apps.leads.models import LeadSiteSurvey
    from apps.projects.models import SiteSurvey

    lead_survey, _ = LeadSiteSurvey.objects.get_or_create(
        lead_id=lead.id,
        defaults={
            'status': 'Pending',
            'latitude': lat,
            'longitude': lng,
            'site_address': getattr(lead, 'address', '') or '',
        },
    )
    ls_updates = []
    if lat and lead_survey.latitude != lat:
        lead_survey.latitude = lat
        ls_updates.append('latitude')
    if lng and lead_survey.longitude != lng:
        lead_survey.longitude = lng
        ls_updates.append('longitude')
    address = (getattr(lead, 'address', None) or '').strip()
    if address and not (lead_survey.site_address or '').strip():
        lead_survey.site_address = address
        ls_updates.append('site_address')
    if ls_updates:
        lead_survey.save(update_fields=ls_updates + ['updated_at'])

    for project_survey in SiteSurvey.objects.filter(project__lead_id=lead.id).only(
        'id', 'latitude', 'longitude',
    ):
        ps_updates = []
        if lat and project_survey.latitude != lat:
            project_survey.latitude = lat
            ps_updates.append('latitude')
        if lng and project_survey.longitude != lng:
            project_survey.longitude = lng
            ps_updates.append('longitude')
        if ps_updates:
            project_survey.save(update_fields=ps_updates + ['updated_at'])


def resolve_lead_survey_status(lead) -> str:
    """Authoritative survey status for Lead List: project SiteSurvey first, else LeadSiteSurvey."""
    annotated = getattr(lead, 'list_survey_status', None)
    if annotated:
        return normalize_survey_status(annotated)

    # Prefetched projects (optional)
    cache = getattr(lead, '_prefetched_objects_cache', None) or {}
    projects = cache.get('projects')
    if projects is not None:
        ranked = []
        rank = {'Completed': 3, 'In Progress': 2, 'Pending': 1, 'Draft': 1}
        for project in projects:
            site = getattr(project, 'site_survey', None)
            if site and site.status:
                ranked.append(site.status)
        if ranked:
            best = max(ranked, key=lambda s: rank.get(s, 0))
            return normalize_survey_status(best)

    lead_survey = getattr(lead, 'site_survey', None)
    if lead_survey and lead_survey.status:
        return normalize_survey_status(lead_survey.status)

    from apps.projects.models import SiteSurvey

    status = (
        SiteSurvey.objects.filter(project__lead_id=lead.id)
        .order_by('-updated_at')
        .values_list('status', flat=True)
        .first()
    )
    return normalize_survey_status(status)
