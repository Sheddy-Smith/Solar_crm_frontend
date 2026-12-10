from django.db import transaction
from rest_framework import serializers
from .models import Lead, FollowUp, AdminApproval, Quotation, QuotationItem, LeadSiteSurvey, LeadSurveyPhoto
from apps.accounts.models import User
from apps.accounts.serializers import UserSerializer


def _user_name(user):
    return User.public_display_name(user)


def validate_lead_assignee(user):
    """Raise ValidationError if assignee is inactive/deleted (None clears assignment)."""
    if user is None:
        return user
    if not getattr(user, 'is_active', True) or getattr(user, 'is_deleted', False):
        raise serializers.ValidationError('Invalid or inactive user.')
    return user


class LeadSurveyPhotoSerializer(serializers.ModelSerializer):
    class Meta:
        model = LeadSurveyPhoto
        fields = ['id', 'survey', 'image', 'caption', 'uploaded_at']
        read_only_fields = ['uploaded_at']


class LeadSiteSurveySerializer(serializers.ModelSerializer):
    surveyed_by_name = serializers.SerializerMethodField()
    photos = LeadSurveyPhotoSerializer(many=True, read_only=True)

    class Meta:
        model = LeadSiteSurvey
        fields = [
            'id', 'lead', 'site_address', 'latitude', 'longitude', 'mounting_type',
            'site_size_sqft', 'customer_feedback', 'status', 'survey_date',
            'surveyed_by', 'surveyed_by_name', 'photos', 'created_at', 'updated_at',
        ]
        read_only_fields = ['created_at', 'updated_at']

    def get_surveyed_by_name(self, obj):
        return _user_name(obj.surveyed_by)


class FollowUpSerializer(serializers.ModelSerializer):
    created_by_name = serializers.SerializerMethodField()
    lead_customer_name = serializers.CharField(source='lead.customer_name', read_only=True)
    lead_mobile_number = serializers.CharField(source='lead.mobile_number', read_only=True)
    lead_project_name = serializers.CharField(source='lead.project_name', read_only=True)
    lead_status = serializers.CharField(source='lead.status', read_only=True)
    lead_assigned_to = serializers.IntegerField(source='lead.assigned_to_id', read_only=True, allow_null=True)
    lead_created_by = serializers.IntegerField(source='lead.created_by_id', read_only=True, allow_null=True)
    lead_assigned_to_name = serializers.SerializerMethodField()
    lead_created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = FollowUp
        fields = [
            'id', 'lead', 'follow_up_type', 'scheduled_at', 'completed_at', 'status', 'notes',
            'reminder', 'status_after', 'outcome', 'created_by', 'created_by_name', 'created_at',
            'lead_customer_name', 'lead_mobile_number', 'lead_project_name', 'lead_status',
            'lead_assigned_to', 'lead_created_by', 'lead_assigned_to_name', 'lead_created_by_name',
        ]
        read_only_fields = ['created_by', 'created_at']

    def get_created_by_name(self, obj):
        return _user_name(obj.created_by)

    def get_lead_assigned_to_name(self, obj):
        assigned = getattr(obj.lead, 'assigned_to', None) if obj.lead else None
        return _user_name(assigned) if assigned else ''

    def get_lead_created_by_name(self, obj):
        creator = getattr(obj.lead, 'created_by', None) if obj.lead else None
        return _user_name(creator) if creator else ''


class AdminApprovalSerializer(serializers.ModelSerializer):
    requested_by_name = serializers.SerializerMethodField()
    approved_by_name = serializers.SerializerMethodField()
    lead_customer_name = serializers.CharField(source='lead.customer_name', read_only=True)
    lead_mobile_number = serializers.CharField(source='lead.mobile_number', read_only=True)
    lead_project_type = serializers.CharField(source='lead.project_type', read_only=True)
    created_lead_ivrs_number = serializers.CharField(source='created_lead.ivrs_number', read_only=True)

    class Meta:
        model = AdminApproval
        fields = [
            'id', 'lead', 'lead_customer_name', 'lead_mobile_number', 'lead_project_type',
            'ivrs_number', 'duplicate_of', 'created_lead', 'created_lead_ivrs_number',
            'requested_customer_name', 'requested_mobile_number', 'requested_project_name',
            'requested_project_type', 'requested_payload',
            'requested_by', 'requested_by_name', 'approved_by', 'approved_by_name',
            'status', 'reason', 'created_at', 'updated_at',
        ]
        read_only_fields = ['requested_by', 'approved_by', 'created_lead', 'created_at', 'updated_at']

    def get_requested_by_name(self, obj):
        return _user_name(obj.requested_by)

    def get_approved_by_name(self, obj):
        return _user_name(obj.approved_by) if obj.approved_by else ''


class QuotationItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = QuotationItem
        fields = ['id', 'item_name', 'brand', 'specification', 'quantity', 'unit', 'rate', 'amount']


class QuotationSerializer(serializers.ModelSerializer):
    items = QuotationItemSerializer(many=True, required=False)
    created_by_name = serializers.SerializerMethodField()
    sales_executive_name = serializers.SerializerMethodField()
    customer_name = serializers.SerializerMethodField()
    lead_customer_name = serializers.SerializerMethodField()
    lead_ivrs_number = serializers.SerializerMethodField()
    lead_mobile_number = serializers.SerializerMethodField()
    lead_status = serializers.SerializerMethodField()
    project_name = serializers.SerializerMethodField()
    project_code = serializers.SerializerMethodField()
    lead_project_name = serializers.SerializerMethodField()
    lost_lead_warning = serializers.SerializerMethodField()
    cost_per_watt = serializers.ReadOnlyField()
    estimated_annual_savings = serializers.ReadOnlyField()
    roi_percent = serializers.ReadOnlyField()
    payback_period_years = serializers.ReadOnlyField()

    class Meta:
        model = Quotation
        fields = [
            'id', 'customer', 'customer_name', 'lead', 'project',
            'project_name', 'project_code', 'lead_project_name',
            'lead_customer_name', 'lead_ivrs_number', 'lead_mobile_number', 'lead_status',
            'lost_lead_warning', 'items',
            'quotation_number', 'template', 'quotation_date', 'valid_till',
            'sales_executive', 'sales_executive_name',
            'company_name', 'alternate_number', 'email', 'gst_number', 'aadhaar_number', 'address', 'city', 'state', 'pincode',
            'project_type', 'installation_type', 'sanctioned_load_kw', 'monthly_electricity_bill', 'discom_name',
            'existing_meter_number', 'connection_type', 'consumer_number', 'execution_timeline',
            'plant_capacity_kw', 'bom_version', 'pricing_frozen', 'revision_of',
            'finalized_by', 'finalized_at',
            'estimated_annual_generation', 'shadow_free_area', 'module_orientation',
            'panel_brand', 'panel_model', 'panel_type', 'panel_wattage', 'number_of_panels', 'total_dc_capacity',
            'inverter_brand', 'inverter_model', 'inverter_type', 'inverter_capacity', 'inverter_quantity',
            'structure_type', 'structure_material', 'coating_details', 'foundation_type', 'wind_speed_rating',
            'dc_cable', 'ac_cable', 'earthing_kit', 'lightning_arrester', 'acdb', 'dcdb', 'connectors',
            'mc4_connector', 'cable_tray', 'fasteners', 'pvc_pipe',
            'material_cost', 'structure_cost', 'installation_cost', 'transportation_cost',
            'liaisoning_charges', 'net_metering_charges', 'other_charges',
            'subsidy_applicable', 'subsidy_amount', 'customer_contribution',
            'subtotal', 'gst_percent', 'gst_amount', 'discount', 'grand_total',
            'subject', 'cover_letter', 'tilt_angle_range', 'net_meter_details', 'infra_items',
            'govt_liasoning_details', 'structure_spec_details',
            'monthly_production_units', 'tariff_rate_per_unit', 'annual_saving_amount', 'plant_life_years',
            'use_split_gst', 'project_cost_with_gst', 'taxable_value', 'gst_5_amount', 'gst_18_amount',
            'net_metering_including', 'lt_panel_including', 'walkway_including', 'cleaning_solution_including',
            'payment_terms_text', 'validity_text', 'terms_and_conditions',
            'advance_percent', 'material_dispatch_percent', 'installation_percent', 'commissioning_percent',
            'panel_warranty', 'inverter_warranty', 'structure_warranty', 'workmanship_warranty',
            'special_instructions', 'scope_of_work', 'exclusions', 'notes',
            'cost_per_watt', 'estimated_annual_savings', 'roi_percent', 'payback_period_years',
            'status', 'created_by', 'created_by_name', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'created_by', 'quotation_number', 'subtotal', 'gst_amount', 'grand_total',
            'customer_contribution', 'total_dc_capacity', 'taxable_value', 'gst_5_amount', 'gst_18_amount',
            'pricing_frozen', 'finalized_by', 'finalized_at', 'created_at', 'updated_at',
        ]

    def get_customer_name(self, obj):
        if obj.customer_id:
            return obj.customer.name
        if obj.lead_id:
            return obj.lead.customer_name
        return ''

    def get_lead_customer_name(self, obj):
        return obj.lead.customer_name if obj.lead_id else ''

    def get_project_name(self, obj):
        if obj.project_id and getattr(obj.project, 'project_name', None):
            return obj.project.project_name
        if obj.lead_id and getattr(obj.lead, 'project_name', None):
            return obj.lead.project_name
        return ''

    def get_project_code(self, obj):
        if obj.project_id:
            return getattr(obj.project, 'project_id', '') or ''
        return ''

    def get_lead_project_name(self, obj):
        return obj.lead.project_name if obj.lead_id else ''

    def get_lead_ivrs_number(self, obj):
        return obj.lead.ivrs_number if obj.lead_id else ''

    def get_lead_mobile_number(self, obj):
        return obj.lead.mobile_number if obj.lead_id else ''

    def get_lead_status(self, obj):
        return obj.lead.status if obj.lead_id else ''

    def get_lost_lead_warning(self, obj):
        if obj.lead_id and obj.lead.status == 'Lost':
            return 'Lead is marked Lost — quotation is still allowed; Lead status will not change.'
        return ''

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = getattr(self, 'instance', None)
        customer = attrs.get('customer', getattr(instance, 'customer', None))
        lead = attrs.get('lead', getattr(instance, 'lead', None))
        if customer is None and lead is not None:
            # Auto-resolve Customer Master from Lead when possible.
            if getattr(lead, 'customer_id', None):
                attrs['customer'] = lead.customer
            else:
                from apps.accounts_module.services import find_party_by_phone, get_or_create_party_for_lead_safe
                party = find_party_by_phone(lead.mobile_number)
                if party is None:
                    party = get_or_create_party_for_lead_safe(lead, user=self.context.get('request') and self.context['request'].user)
                attrs['customer'] = party
        customer = attrs.get('customer', getattr(instance, 'customer', None))
        if customer is None:
            raise serializers.ValidationError({
                'customer': 'Customer is required. Link an existing Customer or create one before saving the quotation.',
            })
        if getattr(customer, 'account_type', 'Customer') != 'Customer':
            raise serializers.ValidationError({'customer': 'Quotation customer must be a Customer party.'})
        if getattr(customer, 'status', '') == 'Merged':
            raise serializers.ValidationError({'customer': 'Cannot attach quotation to a merged Customer.'})
        project = attrs.get('project', getattr(instance, 'project', None))
        if project is not None:
            project_customer_id = getattr(project, 'customer_id', None)
            if project_customer_id and customer and project_customer_id != getattr(customer, 'id', None):
                raise serializers.ValidationError({
                    'project': 'Project must belong to the same Customer as the quotation.',
                })
        return attrs

    def get_created_by_name(self, obj):
        return _user_name(obj.created_by)

    def get_sales_executive_name(self, obj):
        return _user_name(obj.sales_executive) if obj.sales_executive else ''

    def _sync_downstream(self, quotation):
        """Quotation pricing → customer ledger; materials → material planning.

        Uses a durable outbox (QuotationDownstreamSync) scheduled via on_commit
        so a sync failure never rolls back the quotation, and retries can repair
        ledger / material-plan drift.
        """
        from .quotation_sync import enqueue_quotation_downstream_sync
        request = self.context.get('request')
        user = getattr(request, 'user', None) if request else None
        enqueue_quotation_downstream_sync(quotation, user=user)

    def create(self, validated_data):
        items_data = validated_data.pop('items', [])
        request = self.context.get('request')
        user = getattr(request, 'user', None) if request else None
        with transaction.atomic():
            quotation = Quotation.objects.create(**validated_data)
            for item_data in items_data:
                QuotationItem.objects.create(quotation=quotation, **item_data)
            quotation.recalculate_totals()
            # Pending outbox row is written in this same transaction; process after commit.
            from .quotation_sync import enqueue_quotation_downstream_sync
            enqueue_quotation_downstream_sync(quotation, user=user)
        return quotation

    def update(self, instance, validated_data):
        items_data = validated_data.pop('items', None)
        request = self.context.get('request')
        user = getattr(request, 'user', None) if request else None
        # Approved / frozen quotations cannot silently rewrite pricing or line items.
        frozen = bool(
            instance.pricing_frozen
            or (instance.status or '') in ('Approved', 'Superseded')
        )
        pricing_keys = {
            'grand_total', 'subtotal', 'material_cost', 'installation_cost', 'structure_cost',
            'transportation_cost', 'liaisoning_charges', 'net_metering_charges', 'other_charges',
            'customer_contribution', 'discount', 'gst_percent', 'gst_amount', 'subsidy_amount',
            'plant_capacity_kw', 'bom_version', 'items',
        }
        if frozen:
            # Allow workflow-only transition to Superseded when another quote is marked Final.
            incoming = self.initial_data if isinstance(self.initial_data, dict) else {}
            new_status = validated_data.get('status', instance.status)
            status_only = (
                set(validated_data.keys()) <= {'status'}
                and new_status in ('Superseded', 'Approved', 'Cancelled')
                and items_data is None
            )
            if items_data is not None:
                raise serializers.ValidationError({
                    'items': 'Final quotation is frozen. Create a revision Draft instead of editing lines.',
                })
            attempted = sorted({k for k in pricing_keys if k in incoming or k in validated_data})
            if attempted and not status_only:
                raise serializers.ValidationError({
                    'detail': 'Final quotation pricing is frozen. Create a revision Draft to change amounts.',
                    'blocked_fields': attempted,
                })
            if not status_only and 'status' not in validated_data and attempted:
                raise serializers.ValidationError({
                    'detail': 'Final quotation pricing is frozen. Create a revision Draft to change amounts.',
                })
        with transaction.atomic():
            new_status = validated_data.get('status', instance.status)
            # Marking Approved via PATCH also supersedes other Finals for same project/lead.
            if new_status == 'Approved' and (instance.status or '') != 'Approved':
                scope = Quotation.objects.filter(is_deleted=False, status='Approved').exclude(pk=instance.pk)
                if instance.project_id:
                    scope = scope.filter(project_id=instance.project_id)
                elif instance.lead_id:
                    scope = scope.filter(lead_id=instance.lead_id)
                scope.update(status='Superseded', pricing_frozen=True)
            for attr, value in validated_data.items():
                setattr(instance, attr, value)
            if new_status == 'Approved':
                instance.pricing_frozen = True
            instance.save()
            if items_data is not None:
                instance.items.all().delete()
                for item_data in items_data:
                    QuotationItem.objects.create(quotation=instance, **item_data)
            instance.recalculate_totals()
            from .quotation_sync import enqueue_quotation_downstream_sync
            enqueue_quotation_downstream_sync(instance, user=user)
        return instance


class LeadListSerializer(serializers.ModelSerializer):
    assigned_to_name = serializers.SerializerMethodField()
    created_by_name = serializers.SerializerMethodField()
    created_at_display = serializers.SerializerMethodField()
    survey_status = serializers.SerializerMethodField()

    class Meta:
        model = Lead
        fields = [
            'id', 'customer', 'customer_name', 'mobile_number', 'ivrs_number',
            'alternate_number', 'email', 'source',
            'project_name', 'project_type', 'estimated_capacity', 'project_cost',
            # Needed for Create Lead → Continue with Basic Details prefill
            # (duplicate-mobile flow). IVRS/project stay optional on the form.
            'address', 'city', 'state', 'latitude', 'longitude',
            'status', 'priority', 'category', 'remarks',
            'assigned_to', 'assigned_to_name', 'created_by', 'created_by_name',
            'next_follow_up', 'created_at', 'created_at_display', 'last_activity_at', 'survey_status',
        ]

    def get_assigned_to_name(self, obj):
        return _user_name(obj.assigned_to) if obj.assigned_to else ''

    def get_created_by_name(self, obj):
        return _user_name(obj.created_by)

    def get_created_at_display(self, obj):
        # Immutable first-add timestamp (auto_now_add) — date + time, never rewritten on edit.
        if not obj.created_at:
            return '—'
        return obj.created_at.strftime('%d %b %Y, %I:%M %p')

    def get_survey_status(self, obj):
        from apps.projects.survey_lead_sync import resolve_lead_survey_status
        return resolve_lead_survey_status(obj)


class LeadDetailSerializer(serializers.ModelSerializer):
    assigned_to_detail = UserSerializer(source='assigned_to', read_only=True)
    created_by_name = serializers.SerializerMethodField()
    follow_ups = serializers.SerializerMethodField()
    quotations = QuotationSerializer(many=True, read_only=True)
    approvals = AdminApprovalSerializer(many=True, read_only=True)
    site_survey = LeadSiteSurveySerializer(read_only=True)
    created_at_display = serializers.SerializerMethodField()
    survey_status = serializers.SerializerMethodField()

    class Meta:
        model = Lead
        fields = '__all__'
        read_only_fields = ['created_by', 'created_at', 'updated_at', 'last_activity_at']

    def get_created_by_name(self, obj):
        return _user_name(obj.created_by)

    def get_created_at_display(self, obj):
        # First-time lead add timestamp — fixed forever (not last_activity / updated_at).
        if not obj.created_at:
            return '—'
        return obj.created_at.strftime('%d %b %Y, %I:%M %p')

    def get_follow_ups(self, obj):
        qs = obj.follow_ups.filter(is_deleted=False)
        return FollowUpSerializer(qs, many=True).data

    def get_survey_status(self, obj):
        from apps.projects.survey_lead_sync import resolve_lead_survey_status
        return resolve_lead_survey_status(obj)

    def validate_assigned_to(self, value):
        return validate_lead_assignee(value)


class LeadCreateSerializer(serializers.ModelSerializer):
    class Meta:
        model = Lead
        fields = [
            'id', 'customer', 'customer_name', 'mobile_number', 'ivrs_number',
            'alternate_number', 'email',
            'project_name', 'project_type', 'estimated_capacity', 'project_cost', 'requirement_details',
            'address', 'city', 'state', 'latitude', 'longitude',
            'source', 'priority', 'remarks',
            'status', 'next_follow_up', 'assigned_to', 'created_at',
        ]
        read_only_fields = ['id', 'created_at']
        extra_kwargs = {'status': {'required': True}, 'customer': {'required': False, 'allow_null': True}}

    def validate_ivrs_number(self, value):
        if value and Lead.objects.filter(ivrs_number=value).exists():
            raise serializers.ValidationError('IVRS number already exists — Admin approval required.')
        return value

    def validate_assigned_to(self, value):
        return validate_lead_assignee(value)

    def validate(self, attrs):
        ivrs = (attrs.get('ivrs_number') or '').strip()
        if not ivrs:
            raise serializers.ValidationError({'ivrs_number': 'IVRS Number is required.'})
        return attrs

    def create(self, validated_data):
        lead = super().create(validated_data)
        if not lead.customer_id:
            from apps.accounts_module.services import get_or_create_party_for_lead_safe
            request = self.context.get('request')
            user = getattr(request, 'user', None) if request else None
            get_or_create_party_for_lead_safe(lead, user=user)
            lead.refresh_from_db(fields=['customer'])
        return lead
