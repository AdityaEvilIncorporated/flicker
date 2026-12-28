# B00 Base (always on)

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 0 (see `release.md`). **Also read:** `architecture.md`, `offline.md`.

## Rules

.01 sign-in and reset · .02 staff, PINs, roles · .03 restaurants and outlets · .04 customers · .05 activity log · .06 dock switches (checked on every request) · .07 offline and sync · .08 QR send and scan · .09 dock messages · .10 settings · .11 backup and export · .12 devices (name, bill series, revoke) · .13 live updates and alerts · .14 setup engine · .15 security · .16 health reporting

Roles: Owner (all, incl. subscription), Manager (menu, staff, reports, voids, unpaid tables), Cashier (orders, bills, payments, shifts), Waiter (tables, orders, calls, collecting, stock-out), Kitchen (tickets, status, stock-out).

**Added by D-008:** managers also manage devices and switch approved docks on and off.

## Reuse from `tableos-fresh`

Permissions table, PIN hashing, India day and financial year, tenant transaction pattern and the feature resolver. Sign-in, offline storage, QR sync and live updates are new. See the audit, "Base".

## Screens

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

**Missing:** Backup status and owner two-step sign-in have no screen.

## Where screens and plan differ (follow the plan)

- `b3_idle_lock` shows a 3 minute lock. The plan says 5 minutes by default, editable.
