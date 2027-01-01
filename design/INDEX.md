# Screens

Newer drawings, agreed by the owner on 30 December 2026, are described in words in [AGREED-SCREENS.md](AGREED-SCREENS.md). Where they differ from a screen below, the newer one wins.

312 folders were exported from Stitch, one per screen, each with `screen.png` and `code.html`.

**The screens are not in this repo.** They use real restaurant names and phone numbers as sample content, and the repo is public. They are in the Claude project's Library: the first 229 in `flicker-screens-1.zip` and `flicker-screens-2.zip`, 45 more, with names starting `a`, `b00` or `d`, in `screens/flicker-screens-3-new-45.zip`, and the last 38 in `screens/flicker-screens-4-new-38.zip`; other agents ask the owner for a copy. Open only the folders your task names. Replace sample names and numbers with made-up ones in anything you build.

**The screens are design examples only (D-011).** Take the layout and look from them, never the wording, legal terms, promises, prices or facts.

The rules for using them:

The screens are already designed in Google Stitch and are added by the owner to `design/` in the repo (or to the chat context).

- Put them in one folder per dock, such as `design/D08-qr-ordering/`, with `design/system/` for colours, type and components. `design/INDEX.md` lists screen, dock and file.
- Read only the screens your task names. Prefer exported code or text over images to save usage.
- Screens set the look and layout. The rules in this plan set the behaviour; where they differ, follow the plan and report it.
- Stitch code is a reference: build with the shared `ui` components.
- If a screen or state (loading, empty, error, offline, locked) is missing, say so in the report and follow the design system.

## Look

Colours, type, spacing, corners and motion are in `tabula_by_anatomlabs_design_system.md` in the same zip. Since 1 January 2027 our own look in `packages/ui/README.md` replaces its font, colours and borders (T-135). What stays: touch targets of at least 48 px, no shadows, tabular figures, every status shown as icon and word. It refers to a `components/` folder that is not in the export.

## By dock

### Shared states (4)

- Empty: `state_empty_mobile_390`
- Error: `state_error_mobile_390`
- Loading Skeleton: `state_loading_skeleton_mobile_390`
- Offline: `state_offline_mobile_390`

### Public site (14)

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

### Signup and setup (22)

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

### Owner plan and billing (11)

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

### Admin panel (26)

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
- Restaurants List: `a03_restaurants_list_desktop_1440`
- Record Payment: `a06_record_payment_desktop_1440`
- View Private Data: `a03_view_private_data_desktop_1440`
- Member Limits: `a10_member_limits_desktop_1440`
- Admin Two-Step Setup: `a10_admin_two_step_setup_desktop_1440`

### B00 Base (31)

- Activity Log: `b3_activity_log_desktop_1440`
- Camera Permission: `b3_camera_permission_mobile_390`
- Conflict Review: `b3_conflict_review_mobile_390`
- Customers: `b3_customers_mobile_390`
- Data Export: `b3_data_export_mobile_390`
- Device Naming: `b3_device_naming_mobile_390`
- Devices: `b3_devices_mobile_390`
- First Load: `b3_first_load_mobile_390`
- Idle Lock: `b3_idle_lock_mobile_390`
- Install to Home Screen: `b3_install_to_home_screen_mobile_390`
- Notifications: `b3_notifications_mobile_390`
- PIN Login: `b3_pin_login_mobile_390`
- Role Home: `b3_role_home_screens_mobile_390`
- Scan QR: `b3_scan_qr_mobile_390`
- Send by QR: `b3_send_by_qr_2_of_4_mobile_390`
- Settings: `b3_settings_mobile_390`
- Splash: `b3_splash_mobile_390`
- Staff & Roles: `b3_staff_roles_mobile_390`
- Switch Staff: `b3_staff_switch_mobile_390`
- Sync Queue: `b3_sync_queue_mobile_390`
- Update Available: `b3_update_available_mobile_390`
- Owner Home: `b00_owner_home_mobile_390`
- Features: `b00_features_mobile_390`
- Switch Off Feature: `b00_switch_off_feature_mobile_390`
- Security: `b00_security_mobile_390`
- Backup: `b00_backup_mobile_390`
- Two-Step Setup: `b00_two_step_setup_mobile_390`
- Recovery Codes: `b00_recovery_codes_mobile_390`
- Two-Step Sign-in: `b00_two_step_sign_in_mobile_390`
- Received by QR: `b00_received_by_qr_mobile_390`
- Customer Details: `b00_customer_details_mobile_390`

### D01 Menu (15)

- Combos: `b4_combos_mobile_390`
- Edit Menu Item: `b4_item_editor_mobile_390`
- Menu Items: `b4_menu_item_list_mobile_390`
- Diner menu: `b4_public_digital_menu_mobile_390`
- Stock-Out: `b4_stock_out_mobile_390`
- Timed Menus: `b4_timed_menus_mobile_390`
- Menu Upload Preview: `b4_upload_preview_with_errors_desktop_1440`
- Variants & Add-ons: `b4_variants_add_ons_mobile_390`
- Item Prices: `d01_item_prices_mobile_390`
- Weigh and Add: `d01_weigh_and_add_mobile_390`
- Item details: `d01_item_details_mobile_390`
- Menu categories: `d01_menu_categories_mobile_390`
- Menu upload changes: `d01_menu_upload_changes_desktop_1440`
- New combo: `d01_new_combo_mobile_390`
- New timed menu: `d01_new_timed_menu_mobile_390`

### D02 Orders (17)

- Cancel Item with Manager PIN: `b4_cancel_with_manager_pin_mobile_390`
- Cart: `b4_cart_mobile_390`
- Hold Order: `b4_hold_order_mobile_390`
- Open Orders: `b4_open_orders_mobile_390`
- Order Detail: `b4_order_detail_mobile_390`
- Kitchen Notes: `b4_order_notes_mobile_390`
- Order Pad: `b4_order_pad_mobile_390`
- Phone Order: `b4_phone_order_mobile_390`
- Pickup Token Screen: `b4_pickup_token_screen_desktop_1440`
- Pre-Orders: `b4_pre_order_mobile_390`
- Quick Sell: `b4_quick_sell_mobile_390`
- Self-Order Kiosk: `b4_self_order_kiosk_tablet_1024`
- Tokens: `b4_tokens_mobile_390`
- Order Pad: `staff_order_taking_mobile_390`
- Token Status: `d02_token_status_mobile_390`
- New Pre-order: `d02_new_pre_order_mobile_390`
- Order settings: `d02_order_settings_mobile_390`

### D03 Billing and GST (11)

- Bill Preview: `b5_bill_preview_mobile_390`
- Discount with PIN: `b5_discount_with_pin_mobile_390`
- Online Bill: `b5_online_bill_page_mobile_390`
- Past Bills: `b5_past_bills_mobile_390`
- Per-Person Bill: `b5_per_person_bill_mobile_390`
- Send Bill: `b5_send_bill_mobile_390`
- Service Charge: `b5_service_charge_staff_only_mobile_390`
- Split Bill: `b5_split_bill_mobile_390`
- Tax Settings: `b5_tax_settings_mobile_390`
- Void & Refund: `b5_void_refund_mobile_390`
- Customer GSTIN: `d03_customer_gstin_mobile_390`

### D04 Payments (11)

- Card Payment: `b5_card_payment_mobile_390`
- Cash Payment: `b5_cash_with_change_mobile_390`
- Collections by Staff: `b5_collections_by_staff_mobile_390`
- Payment Gateway Setup: `b5_gateway_setup_mobile_390`
- Payment Failed: `b5_payment_failed_mobile_390`
- Payment History: `b5_payment_history_desktop_1440`
- Payment Overpaid: `b5_payment_overpaid_mobile_390`
- Payment Pending: `b5_payment_pending_mobile_390`
- Split Payment: `b5_split_payment_mobile_390`
- UPI QR Payment: `b5_upi_qr_payment_mobile_390`
- UPI QR Billing: `staff_upi_qr_billing_mobile_390`

### D05 Tables (16)

- Floor Editor: `b6_floor_editor_desktop_1440`
- Floor Offline: `b6_floor_offline_banner_mobile_390`
- Free Table: `b6_free_table_mobile_390`
- Manager Close Table: `b6_manager_close_unpaid_free_meal_mobile_390`
- Merge Tables: `b6_merge_tables_mobile_390`
- Move Table: `b6_move_table_mobile_390`
- Reservations: `b6_reservations_mobile_390`
- Table T4 Card: `b6_table_card_mobile_390`
- Table Issues: `b6_table_issues_mobile_390`
- Waiter Floor Grid: `b6_waiter_grid_with_needs_me_mobile_390`
- Waitlist: `b6_waitlist_mobile_390`
- Floor Grid: `staff_floor_grid_mobile_390`
- Floor & Order Split View: `staff_floor_order_split_view_tablet_1024`
- Add to waitlist: `d05_add_to_waitlist_mobile_390`
- New reservation: `d05_new_reservation_mobile_390`
- Seat guests: `d05_seat_guests_mobile_390`

### D06 Kitchen (13)

- Told Kitchen: `b6_told_kitchen_mobile_390`
- Cancelled Item: `b7_cancelled_item_tablet_1024`
- Completed Tickets: `b7_completed_tickets_tablet_1024`
- Course Hold: `b7_course_hold_tablet_1024`
- Late Ticket Alert: `b7_late_ticket_tablet_1024`
- Kitchen Output Toggles: `b7_screen_slip_spoken_toggles_mobile_390`
- Station Filter: `b7_station_filter_tablet_1024`
- Kitchen Ticket Board: `b7_ticket_board_tablet_1024`
- Kitchen Display (KDS): `staff_kitchen_display_kds_tablet_1024`
- Item actions: `d06_item_actions_mobile_390`
- Kitchen board: `d06_kitchen_board_mobile_390`
- Stations: `d06_stations_mobile_390`
- Tell the kitchen: `d06_tell_the_kitchen_mobile_390`

### D07 Printing (7)

- 58mm & 80mm Receipt Layouts: `b7_58mm_80mm_bill_kot_layouts_desktop_1440`
- Print Helper: `b7_print_helper_download_pairing_desktop_1440`
- Printer Errors & Retry: `b7_printer_errors_retry_mobile_390`
- Printer List: `b7_printer_list_mobile_390`
- Printer Setup: `b7_printer_setup_mobile_390`
- Test Print: `b7_test_print_mobile_390`
- Print Settings: `d07_print_settings_mobile_390`

### D08 QR ordering (27)

- Table Calls: `b6_table_calls_i_ve_got_it_mobile_390`
- Order Accepted & Rejected: `b8_accepted_rejected_mobile_390`
- Add More Items: `b8_add_more_items_mobile_390`
- Call Waiter: `b8_call_waiter_mobile_390`
- Table Bill: `b8_diner_bill_service_charge_mobile_390`
- Diner menu: `b8_diner_menu_mobile_390`
- Table Order List: `b8_diner_order_list_dispute_mobile_390`
- Item Sheet: `b8_item_sheet_mobile_390`
- Staff Edited Your Order: `b8_live_staff_edit_with_ok_mobile_390`
- Live Order Status: `b8_live_status_wait_time_mobile_390`
- Menu Filters: `b8_menu_filters_mobile_390`
- Show QR to Waiter: `b8_offline_qr_for_waiter_mobile_390`
- QR Orders Paused: `b8_orders_paused_mobile_390`
- Choose How to Pay: `b8_pay_full_own_share_mobile_390`
- Payment Failed: `b8_payment_failure_mobile_390`
- Payment Success: `b8_payment_success_mobile_390`
- Room & Outdoor Ordering: `b8_room_outdoor_ordering_mobile_390`
- Shared Table Cart: `b8_shared_table_cart_mobile_390`
- Waiting for Staff: `b8_waiting_for_staff_mobile_390`
- WhatsApp Order: `b8_whatsapp_order_mobile_390`
- New QR Order: `d08_new_qr_order_mobile_390`
- QR Ordering Settings: `d08_qr_ordering_settings_mobile_390`
- Menu look: `d08_menu_look_mobile_390`
- My Orders: `d08_my_orders_mobile_390`
- Order places: `d08_order_places_mobile_390`
- Visit ended: `d08_visit_ended_mobile_390`
- Who can accept: `d08_who_can_accept_mobile_390`

### D09 Shifts and cash (8)

- Blind Shift Close: `b9_blind_close_mobile_390`
- Petty Cash: `b9_petty_cash_mobile_390`
- Shift Open: `b9_shift_open_mobile_390`
- Waiter Handover: `b9_waiter_handover_mobile_390`
- Shift Console: `staff_shift_console_desktop_1440`
- Before You Close: `d09_before_you_close_mobile_390`
- Shift Result: `d09_shift_result_mobile_390`
- Event Totals: `d09_event_totals_mobile_390`

### D10 Stock and recipes (7)

- Stock & Inventory: `b9_stock_inventory_desktop_1440`
- Add purchase: `d10_add_purchase_mobile_390`
- Count stock: `d10_count_stock_mobile_390`
- Recipe: `d10_recipe_mobile_390`
- Stock list: `d10_stock_list_mobile_390`
- Stock upload: `d10_stock_upload_desktop_1440`
- Wastage: `d10_wastage_mobile_390`

### D11 Accounts (6)

- Add expense: `d11_add_expense_mobile_390`
- Credit account: `d11_credit_account_mobile_390`
- Credit customers: `d11_credit_customers_mobile_390`
- Expenses: `d11_expenses_mobile_390`
- Profit and loss: `d11_profit_and_loss_mobile_390`
- Tax and tally export: `d11_tax_and_tally_export_desktop_1440`

### D12 Staff (9)

- Check In: `d12_check_in_mobile_390`
- Who Is Here: `d12_who_is_here_mobile_390`
- Add or Fix Entry: `d12_add_or_fix_entry_mobile_390`
- My Shifts: `d12_my_shifts_mobile_390`
- Tips: `d12_tips_mobile_390`
- Check-in QR: `d12_check_in_qr_tablet_1024`
- PIN Check-in: `d12_pin_check_in_tablet_1024`
- Roster: `d12_roster_desktop_1440`
- Attendance Upload: `d12_attendance_upload_desktop_1440`

### D13 Reports (6)

- Day Summary: `d13_day_summary_mobile_390`
- Sales: `d13_sales_mobile_390`
- Items and Busy Hours: `d13_items_and_busy_hours_mobile_390`
- Busy Hours: `d13_busy_hours_mobile_390`
- Tax and Changes: `d13_tax_and_changes_mobile_390`
- Reports: `d13_reports_desktop_1440`

### D14 Multi-outlet (5)

- Outlet Compare: `b11_outlet_compare_desktop`
- Outlets: `b11_outlets_desktop`
- Shared Menu Publish Preview: `b11_shared_menu_publish_preview_desktop`
- Outlet manager home: `d14_outlet_manager_home_mobile_390`
- Outlet prices: `d14_outlet_prices_desktop_1440`

### D15 Punch card (9)

- At-Home Loyalty Card: `b10_at_home_card_mobile_390`
- Birthday Reward: `b10_birthday_reward_mobile_390`
- Card Themes: `b10_card_themes_mobile_390`
- Punch Card Stamping (4 Frames): `b10_punch_card_stamping_4_frames`
- Reward Unlocked: `b10_reward_unlock_confetti_mobile_390`
- Staff Stamp & Redeem: `b10_staff_stamp_redeem_mobile_390`
- Join Card: `d15_join_card_mobile_390`
- Verify Phone: `d15_verify_phone_mobile_390`
- My Details: `d15_my_details_mobile_390`

### D16 Rewards (6)

- Coupons: `b10_coupons_mobile_390`
- Happy Hour: `b10_happy_hour_mobile_390`
- Points Wallet: `b10_points_wallet_mobile_390`
- Prepaid Credit: `b10_prepaid_credit_mobile_390`
- Reward Rules: `b10_reward_rules_mobile_390`
- Points Rules: `d16_points_rules_mobile_390`

### D17 Follow-ups (8)

- Diner Feedback: `b10_diner_feedback_mobile_390`
- Feedback Results: `b10_feedback_results_mobile_390`
- Follow-up Templates & Rules: `b10_follow_up_templates_rules_mobile_390`
- WhatsApp Opt-Out List: `b10_opt_out_mobile_390`
- Message Send Queue: `b10_send_queue_mobile_390`
- WhatsApp Connect: `b10_whatsapp_connect_mobile_390`
- Message Rules: `d17_message_rules_mobile_390`
- Follow up results: `d17_follow_up_results_desktop_1440`

### D18 Games (4)

- Scratch Card Prize Controls: `b10_prize_controls_mobile_390`
- Referrals: `b10_referrals_mobile_390`
- Scratch Card (3 Frames): `b10_scratch_card_3_frames`
- Visit Streaks: `b10_streaks_mobile_390`

### D19 Delivery (6)

- Delivery Log: `b11_delivery_log_mobile`
- Delivery Dispatch Board: `b11_dispatch_board_desktop`
- Aggregator Payout Matching: `b11_payout_matching_desktop`
- Rider App: `b11_rider_mobile`
- Dispatch: `d19_dispatch_mobile_390`
- Payout matching: `d19_payout_matching_mobile_390`

### D20 Bar (5)

- Age Check: `b11_age_check_mobile`
- Bar Tabs: `b11_bar_tabs_mobile`
- Bottle Stock: `b11_bottle_stock_mobile`
- Bar rules: `d20_bar_rules_mobile_390`
- Food and bar bill: `d20_food_and_bar_bill_mobile_390`

### D21 Meal plans (3)

- Meal Plan Check-In: `b11_meal_check_in_mobile`
- Meal Plans: `b11_meal_plans_mobile`
- Meal Plan Renewals: `b11_meal_renewal_mobile`

### D22 Catering (5)

- Customer Quote Approval: `b11_catering_approval_mobile`
- Catering Balance: `b11_catering_balance_mobile`
- Catering Calendar: `b11_catering_calendar_desktop`
- Catering Event Sheet: `b11_catering_event_sheet_mobile`
- Catering Quote: `b11_catering_quote_mobile`

## Mistakes in the 45 newer screens

Do not copy these:

- Sales and Reports: the chart bars are not to scale. Draw them in proportion to the figures.
- Member Limits and Switch Off Feature: some toggles have no knob. Use the shared toggle.
- Tick boxes are drawn as circles. Use square checkboxes.
- Customer GSTIN: "Format is right" shows on an empty field. Show it only after a valid entry.
- Owner Home: it has a back arrow. A home screen needs none.
- The D12 tablet screens are 768 wide, and the D12 and D13 desktop ones 1280, not what their names say.

## Mistakes in the last 38 screens

Do not copy these:

- New Timed Menu, New Pre-order and New Reservation: times show AM and PM. Use 24-hour time.
- Tell the Kitchen: the items are in normal text. Make them very large, because they are read aloud.
- Kitchen Board on a phone: "New" has no icon. Every status needs an icon and a word.
- Visit Ended: it has a back arrow. The visit is over, so there is nothing to go back to.
- Menu Upload Changes and Dispatch: tick boxes are circles. Use square checkboxes.
- Stock List: the chosen filter is solid teal. Use the pale teal of the other screens.
- Menu Upload Changes, Stock Upload and Outlet Prices: the side menu marks Floor as the open page. Mark the right one.
- The desktop screens are 1280 wide, not the 1440 in their names, and show the product name. Take the name from build settings.

## Missing

Nothing on the list is left to draw. The prompts were 1 to 13 in `missing-screen-prompts.md` and 14 to 18 in the project's Library.

Most phone screens have no tablet or desktop version. Where a spec lists differences between a screen and the plan, the plan wins.
