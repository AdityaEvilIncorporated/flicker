# Signup, billing and admin

> From `docs/PLAN.md` section 7, word for word. Change the plan and this file together.

### Owner journey
Public site → sign up and verify → business type → pick features (live price) → request → approval, with an agreement our team fills in → the owner reads and agrees at sign-in → setup (menu upload, tables, QR sheet, printer, staff) → pay or trial → practice order and bill (kept out of reports) → live. Also: manage plan, help, export, cancel, deletion request.

### Pricing
- Each restaurant has its own price sheet, pre-filled from defaults, every line editable, ₹0 allowed. Changing defaults never changes it. Changes are dated; past bills never change.
- The owner sees a bundle named after the restaurant ("Fasso Bundle"): the features listed and **only the total**. Extras (usage, discounts, GST only once registered) are separate lines. Show old and new total before any change.
- Feature numbers (D03.04) are never reused.
- Trials are given only by AnatomLabs, for chosen features and length. Nothing is charged without the owner's approval; after a trial the features become read-only.
- Removals apply at the next billing date.

### Autopay (subscription only)
Since 30 December 2026: the gateway is Razorpay, card autopay first, UPI autopay behind a switch, also single payments, a setup cost, and a price of its own for each feature and restaurant (D-026, T-098 to T-100). Agreed as drawn.

Variable autopay with a maximum (suggested about 30% above the total, editable), via Cashfree or Razorpay (compare in the autopay task; limits depend on the gateway). Owner approves once; each month the current total is charged after notice. Above the limit needs a new approval (UPI mandates cannot be edited); UPI debits above ₹15,000 need extra approval each time. Failure: retry, pay link, 7-day grace, read-only. Until the gateway is verified, collect by UPI and record it manually.

### Admin panel
A01 home · A02 requests (price each feature: Paid, Trial, Free) · A03 restaurant (overview, features, price, billing, devices, history) · A04 price list and bundles · A05 trials · A06 payments · A07 health · A08 support and announcements · A09 settings · A10 team · A11 approval queue · release control (Coming soon, Beta, Live per dock).

**Superadmin:** everything. **Admin:** assigned restaurants, support, approvals at set prices; price changes, trials and manual payments only if allowed and within limits; can only recommend suspension; no default prices, team or security settings. Two-step sign-in for both. History cannot be erased. Viewing a restaurant's private data needs a reason, is read-only and logged. Always at least one superadmin with recovery codes.

## Screens

**Public site**
- Page Not Found: `b1_404_not_found_mobile_390`
- About AnatomLabs: `b1_about_anatomlabs_mobile_390`
- Contact: `b1_contact_mobile_390`
- Book Demo: `b1_demo_mobile_390`
- Features & Modules: `b1_features_desktop_1440`
- Features & Modules: `b1_features_mobile_390`
- Help Centre: `b1_help_mobile_390`
- Restaurant OS for India: `b1_home_desktop_1440`
- Mobile Home: `b1_home_mobile_390`
- Scheduled Maintenance: `b1_maintenance_mobile_390`
- Pricing Enquiry: `b1_pricing_enquiry_mobile_390`
- Privacy Policy: `b1_privacy_mobile_390`
- Refund Policy: `b1_refund_policy_mobile_390`
- Terms of Service: `b1_terms_mobile_390`

**Signup and setup**
- Approved: `b2_approved_mobile_390`
- Business Type: `b2_business_type_mobile_390`
- Application Declined: `b2_declined_mobile_390`
- Excel Menu Upload: `b2_excel_upload_desktop_1440`
- Excel Menu Upload: `b2_excel_upload_mobile_390`
- Forgot Password: `b2_forgot_password_mobile_390`
- Go Live: `b2_go_live_mobile_390`
- Invite Staff: `b2_invite_staff_mobile_390`
- Log In: `b2_login_mobile_390`
- Module Picker: `b2_module_picker_mobile_390`
- Pending Approval: `b2_pending_approval_mobile_390`
- Practice Order: `b2_practice_order_mobile_390`
- QR Sheet Preview: `b2_qr_sheet_preview_desktop_1440`
- QR Sheet Preview: `b2_qr_sheet_preview_mobile_390`
- Question from Admin: `b2_question_from_admin_mobile_390`
- Request Sent: `b2_request_sent_mobile_390`
- Reset Password: `b2_reset_password_mobile_390`
- Service Setup: `b2_service_setup_mobile_390`
- Setup Checklist: `b2_setup_checklist_mobile_390`
- Sign Up: `b2_sign_up_mobile_390`
- Table Setup: `b2_table_setup_mobile_390`
- Verify Email: `b2_verify_email_mobile_390`

**Owner plan and billing**
- Add or Remove Feature: `b12_add_or_remove_feature_mobile`
- Autopay Setup & Status: `b12_autopay_setup_status_mobile`
- Cancel & Delete Request: `b12_cancel_delete_request_mobile`
- Grace Period: `b12_grace_period_mobile`
- Invoices: `b12_invoices_mobile`
- Confirm New Total: `b12_new_total_confirmation_mobile`
- Spice Garden Bundle: `b12_owner_bundle_mobile`
- Plan Help: `b12_owner_plan_help_mobile`
- Payment Failed: `b12_payment_failed_mobile`
- Read-Only Mode: `b12_read_only_mode_mobile`
- Trial Days Left: `b12_trial_days_left_mobile`

**Admin panel**
- Announcements: `b13_admin_announcements_desktop`
- Maker-Checker Approval Queue: `b13_admin_approval_queue_desktop`
- Bundle Templates: `b13_admin_bundles_desktop`
- System Health: `b13_admin_health_desktop`
- AnatomLabs Admin Home: `b13_admin_home_desktop`
- Payments & Retries: `b13_admin_payments_desktop`
- Master Price List: `b13_admin_price_list_desktop`
- Release Control Per Module: `b13_admin_release_control_desktop`
- Signup Requests: `b13_admin_requests_desktop`
- Platform Settings: `b13_admin_settings_desktop`
- Support Desk: `b13_admin_support_desktop`
- Team & Permissions: `b13_admin_team_permissions_desktop`
- Active Trials: `b13_admin_trials_desktop`
- AnatomLabs Admin Login: `b13_admin_two_step_login_desktop`
- Approval with Per-Restaurant Prices: `b13_approval_per_restaurant_prices_desktop`
- Restaurant Billing: `b13_restaurant_tab_billing_desktop`
- Restaurant Devices: `b13_restaurant_tab_devices_desktop`
- Restaurant Features: `b13_restaurant_tab_features_desktop`
- Restaurant History: `b13_restaurant_tab_history_desktop`
- Restaurant Overview: `b13_restaurant_tab_overview_desktop`
- Restaurant Price: `b13_restaurant_tab_price_desktop`

## Where screens and plan differ (follow the plan)
- `b2_module_picker` and `b12_owner_bundle` mention 18% GST. AnatomLabs has no GSTIN, so subscription bills add no GST until it is registered.
- `b2_module_picker` shows fixed prices per feature. Sign-up shows none: each restaurant gets its own price while its request is approved (D-047).
- `b13_admin_bundles` shows made-up restaurant counts. Show real numbers or none.
