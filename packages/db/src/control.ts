import type { SitePage, TenantStatus } from '@flicker/schemas';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  date,
} from 'drizzle-orm/pg-core';

// Names and types only. Keys, checks and row rules live in migrations/control.

export type AccountKind = 'owner' | 'admin';

export const tenants = pgTable('tenants', {
  id: uuid('id').notNull(),
  name: text('name').notNull(),
  status: text('status').$type<TenantStatus>().notNull().default('pending'),
  city: text('city'),
  /** Who asked for it at signup. Empty for one the team made. */
  createdBy: uuid('created_by'),
  /** Since when diners cannot order in the app here. */
  orderingStoppedAt: timestamp('ordering_stopped_at', { withTimezone: true }),
  /** The most WhatsApp messages the server may send for it in a month. 0: none. */
  whatsappLimit: integer('whatsapp_limit').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tenantMembers = pgTable('tenant_members', {
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authUsers = pgTable('auth_users', {
  id: uuid('id').notNull(),
  email: text('email').notNull(),
  emailVerified: boolean('email_verified').notNull().default(false),
  name: text('name').notNull(),
  image: text('image'),
  accountKind: text('account_kind').$type<AccountKind>().notNull().default('owner'),
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authSessions = pgTable('auth_sessions', {
  id: uuid('id').notNull(),
  userId: uuid('user_id').notNull(),
  token: text('token').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  twoFactorVerified: boolean('two_factor_verified').notNull().default(false),
  activeTenantId: uuid('active_tenant_id'),
  sharedDevice: boolean('shared_device').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authAccounts = pgTable('auth_accounts', {
  id: uuid('id').notNull(),
  userId: uuid('user_id').notNull(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authVerifications = pgTable('auth_verifications', {
  id: uuid('id').notNull(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authTwoFactors = pgTable('auth_two_factors', {
  id: uuid('id').notNull(),
  userId: uuid('user_id').notNull(),
  secret: text('secret').notNull(),
  backupCodes: text('backup_codes').notNull(),
  verified: boolean('verified').notNull().default(false),
  failedVerificationCount: integer('failed_verification_count').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lastUsedStep: bigint('last_used_step', { mode: 'bigint' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dockControls = pgTable('dock_controls', {
  dockId: text('dock_id').notNull(),
  emergencyStopped: boolean('emergency_stopped').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** One row: since when no diner of any restaurant can order in the app. */
export const orderingControl = pgTable('ordering_control', {
  onlyRow: boolean('only_row').notNull().default(true),
  stoppedAt: timestamp('stopped_at', { withTimezone: true }),
});

export const tenantDocks = pgTable('tenant_docks', {
  tenantId: uuid('tenant_id').notNull(),
  dockId: text('dock_id').notNull(),
  approved: boolean('approved').notNull().default(false),
  enabled: boolean('enabled').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
});

export type AdminLevel = 'superadmin' | 'admin';

export const adminMembers = pgTable('admin_members', {
  userId: uuid('user_id').notNull(),
  level: text('level').$type<AdminLevel>().notNull(),
  active: boolean('active').notNull().default(true),
  mayApprove: boolean('may_approve').notNull().default(false),
  mayChangePrices: boolean('may_change_prices').notNull().default(false),
  trialDaysMax: integer('trial_days_max').notNull().default(0),
  mayRecordPayments: boolean('may_record_payments').notNull().default(false),
  /** Sign-ins from before this moment no longer open the panel. The database sets it. */
  signedOutAt: timestamp('signed_out_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const adminAssignments = pgTable('admin_assignments', {
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type SignupState = 'new' | 'question' | 'approved' | 'declined';

export const signupRequests = pgTable('signup_requests', {
  tenantId: uuid('tenant_id').notNull(),
  state: text('state').$type<SignupState>().notNull().default('new'),
  contactName: text('contact_name').notNull(),
  contactEmail: text('contact_email').notNull(),
  contactPhone: text('contact_phone'),
  businessType: text('business_type'),
  dockIds: text('dock_ids').array().notNull().default([]),
  question: text('question'),
  answer: text('answer'),
  declineReason: text('decline_reason'),
  agreedAt: timestamp('agreed_at', { withTimezone: true }),
  termsVersion: text('terms_version'),
  privacyVersion: text('privacy_version'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Release = 'soon' | 'beta' | 'live';

export const priceList = pgTable('price_list', {
  dockId: text('dock_id').notNull(),
  /** Where the approval form starts. Null: every restaurant's price is typed in. */
  pricePaise: bigint('price_paise', { mode: 'number' }),
  floorPaise: bigint('floor_paise', { mode: 'number' }),
  release: text('release').$type<Release>().notNull().default('soon'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type PriceKind = 'paid' | 'trial' | 'free' | 'removed';

export const tenantPrices = pgTable('tenant_prices', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  dockId: text('dock_id').notNull(),
  kind: text('kind').$type<PriceKind>().notNull(),
  pricePaise: bigint('price_paise', { mode: 'number' }).notNull(),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
  setBy: uuid('set_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** What new restaurants are asked for the setup. One row or none. */
export const setupList = pgTable('setup_list', {
  one: boolean('one').notNull().default(true),
  pricePaise: bigint('price_paise', { mode: 'number' }).notNull(),
  floorPaise: bigint('floor_paise', { mode: 'number' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A restaurant's setup cost. Each change adds one; the newest counts. It is charged once. */
export const tenantSetupPrices = pgTable('tenant_setup_prices', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  pricePaise: bigint('price_paise', { mode: 'number' }).notNull(),
  setBy: uuid('set_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** When our team began the setup that a restaurant paid for. */
export const tenantSetupStarts = pgTable('tenant_setup_starts', {
  tenantId: uuid('tenant_id').primaryKey(),
  startedBy: uuid('started_by').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tenantPayments = pgTable('tenant_payments', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  paidOn: date('paid_on').notNull(),
  reference: text('reference').notNull(),
  /** The part of the amount that is for the setup cost. */
  setupPaise: bigint('setup_paise', { mode: 'number' }).notNull().default(0),
  /** Empty: the payment is for the setup cost alone. */
  periodFrom: date('period_from'),
  periodTo: date('period_to'),
  corrects: uuid('corrects'),
  note: text('note'),
  /** Empty: it arrived through the payment service, and `id` is that of its order. */
  recordedBy: uuid('recorded_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A restaurant that has something to pay. The database works out `readOnlyFrom`. */
export const tenantDues = pgTable('tenant_dues', {
  tenantId: uuid('tenant_id').notNull(),
  dueFrom: date('due_from').notNull(),
  noticeOn: date('notice_on'),
  extraUntil: date('extra_until'),
  dockIds: text('dock_ids').array().notNull().default([]),
  readOnlyFrom: timestamp('read_only_from', { withTimezone: true }),
  remindedFor: timestamp('reminded_for', { withTimezone: true }),
  toldFor: timestamp('told_for', { withTimezone: true }),
  loggedFor: timestamp('logged_for', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tenantPlannedRemovals = pgTable('tenant_planned_removals', {
  tenantId: uuid('tenant_id').notNull(),
  dockId: text('dock_id').notNull(),
  /** The feature still works on this day. */
  lastDay: date('last_day').notNull(),
  setBy: uuid('set_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Each change adds one; the newest counts. Read it with `@flicker/station/legal`. */
export const tenantLegal = pgTable('tenant_legal', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  legalName: text('legal_name').notNull(),
  address: text('address').notNull(),
  /** Empty: not registered for GST, as the restaurant says. */
  gstin: text('gstin'),
  /** Empty: not given. */
  fssai: text('fssai'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** What our team wrote into the agreement while approving. Only added to; the newest counts. */
export const tenantDeals = pgTable('tenant_deals', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  /** Who agrees for the restaurant. */
  signatory: text('signatory').notNull(),
  /** Agreed with this restaurant only. Empty: nothing. */
  notes: text('notes'),
  setBy: uuid('set_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** One feature in an agreement. Its own price is left out: owners see the total only. */
export interface AgreedFeature {
  readonly dock: string;
  /** What it was called that day. */
  readonly name: string;
  readonly kind: Exclude<PriceKind, 'removed'>;
  readonly trialEndsAt: string | null;
}

/** What an owner said yes to. Only added to; the database checks it against what stands there. */
export const tenantAgreements = pgTable('tenant_agreements', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  acceptedBy: uuid('accepted_by').notNull(),
  acceptedEmail: text('accepted_email').notNull(),
  /** The newest price row at that moment. Everything up to it is agreed to. */
  priceId: uuid('price_id').notNull(),
  features: jsonb('features').$type<AgreedFeature[]>().notNull(),
  monthPaise: bigint('month_paise', { mode: 'number' }).notNull(),
  afterTrialsPaise: bigint('after_trials_paise', { mode: 'number' }).notNull(),
  /** The newest setup cost at that moment. Empty: none was ever set. */
  setupId: uuid('setup_id'),
  setupPaise: bigint('setup_paise', { mode: 'number' }).notNull().default(0),
  termsVersion: integer('terms_version').notNull(),
  privacyVersion: integer('privacy_version').notNull(),
  refundsVersion: integer('refunds_version'),
  businessVersion: integer('business_version'),
  legalId: uuid('legal_id').notNull(),
  /** The newest words of our team at that moment. Empty: there were none. */
  dealId: uuid('deal_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** What the team switches on or off. One row. */
export const paySettings = pgTable('pay_settings', {
  one: boolean('one').notNull().default(true),
  cardAutopay: boolean('card_autopay').notNull().default(true),
  upiAutopay: boolean('upi_autopay').notNull().default(false),
  oneTime: boolean('one_time').notNull().default(true),
  /** Off: the server refuses to work with live keys. */
  realCharges: boolean('real_charges').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const payHeard = pgTable('pay_heard', {
  live: boolean('live').notNull(),
  lastAt: timestamp('last_at', { withTimezone: true }).notNull(),
});

export const payCustomers = pgTable('pay_customers', {
  tenantId: uuid('tenant_id').notNull(),
  live: boolean('live').notNull(),
  customerId: text('customer_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type PayMethod = 'card' | 'upi';

export const payApprovals = pgTable('pay_approvals', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  live: boolean('live').notNull(),
  method: text('method').$type<PayMethod>().notNull(),
  status: text('status')
    .$type<'asked' | 'active' | 'paused' | 'ending' | 'ended' | 'failed'>()
    .notNull()
    .default('asked'),
  maxPaise: bigint('max_paise', { mode: 'number' }).notNull(),
  tokenId: text('token_id'),
  /** For the charge. The service refuses one without it. */
  phone: text('phone').notNull(),
  last4: text('last4'),
  network: text('network'),
  endedBy: text('ended_by').$type<'owner' | 'bank' | 'replaced'>(),
  checkAt: timestamp('check_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** One request for money. What it is for never changes, and one that was paid stays paid. */
export const payOrders = pgTable('pay_orders', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  live: boolean('live').notNull(),
  kind: text('kind').$type<'once' | 'approval' | 'monthly'>().notNull(),
  approvalId: uuid('approval_id'),
  amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  setupPaise: bigint('setup_paise', { mode: 'number' }).notNull().default(0),
  periodFrom: date('period_from'),
  periodTo: date('period_to'),
  status: text('status')
    .$type<'open' | 'waiting' | 'charging' | 'paid' | 'failed' | 'cancelled'>()
    .notNull(),
  chargeAt: timestamp('charge_at', { withTimezone: true }),
  attempt: integer('attempt').notNull().default(1),
  providerId: text('provider_id'),
  paymentId: text('payment_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  /** False: it was paid already, or it only confirmed the card. The money goes back. */
  counted: boolean('counted'),
  failure: text('failure'),
  told: text('told'),
  checkAt: timestamp('check_at', { withTimezone: true }),
  checks: integer('checks').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const payRefunds = pgTable('pay_refunds', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  part: text('part').$type<'all' | 'setup'>().notNull(),
  askedBy: uuid('asked_by'),
  note: text('note'),
  status: text('status').$type<'asked' | 'sent' | 'done' | 'failed'>().notNull().default('asked'),
  providerId: text('provider_id'),
  checkAt: timestamp('check_at', { withTimezone: true }).defaultNow(),
  checks: integer('checks').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const adminLog = pgTable('admin_log', {
  id: uuid('id').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  userId: uuid('user_id').notNull(),
  restaurantId: uuid('restaurant_id'),
  action: text('action').notNull(),
  path: text('path'),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  note: text('note'),
});

export const siteVersions = pgTable('site_versions', {
  page: text('page').$type<SitePage>().notNull(),
  number: integer('number').notNull(),
  body: text('body').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  publishedBy: uuid('published_by').notNull(),
  /** From this day the owners must have agreed to it. Empty: nobody is asked again. */
  asksFrom: date('asks_from'),
  whatChanged: text('what_changed'),
});

/** What visitors write in the forms of the public site. */
export const enquiries = pgTable('enquiries', {
  id: uuid('id').notNull(),
  about: text('about').$type<'contact' | 'demo' | 'pricing' | 'help'>().notNull(),
  name: text('name').notNull(),
  /** A phone number or an email address, as they typed it. */
  reach: text('reach').notNull(),
  restaurant: text('restaurant'),
  message: text('message'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  sentOn: date('sent_on').notNull().defaultNow(),
  doneAt: timestamp('done_at', { withTimezone: true }),
  doneBy: uuid('done_by'),
});

/** Which owner was sent an email that a trial ends. */
export const tenantTrialNotices = pgTable('tenant_trial_notices', {
  tenantId: uuid('tenant_id').notNull(),
  dockId: text('dock_id').notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  toldAt: timestamp('told_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Which owner was sent an email about which version of a text. */
export const tenantTextNotices = pgTable('tenant_text_notices', {
  tenantId: uuid('tenant_id').notNull(),
  page: text('page').$type<SitePage>().notNull(),
  number: integer('number').notNull(),
  toldAt: timestamp('told_at', { withTimezone: true }).notNull().defaultNow(),
});

/** The number that writes for every restaurant. One row. */
export const whatsappNumber = pgTable('whatsapp_number', {
  one: boolean('one').notNull(),
  numberId: text('number_id'),
  phone: text('phone'),
  name: text('name'),
  problem: text('problem'),
  texts: jsonb('texts')
    /** By the names that Follow-ups has for its texts. */
    .$type<Partial<Record<string, 'waiting' | 'approved' | 'refused'>>>()
    .notNull(),
  checkAt: timestamp('check_at', { withTimezone: true }).notNull(),
  pausedUntil: timestamp('paused_until', { withTimezone: true }),
  pausedFor: text('paused_for'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Which restaurants a guest opened a chat with. `guest` is a keyed hash of their number. */
export const whatsappChats = pgTable('whatsapp_chats', {
  tenantId: uuid('tenant_id').notNull(),
  guest: text('guest').notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
  writtenAt: timestamp('written_at', { withTimezone: true }),
});

export const whatsappCounts = pgTable('whatsapp_counts', {
  tenantId: uuid('tenant_id').notNull(),
  /** The first day of it. */
  month: date('month').notNull(),
  sent: integer('sent').notNull(),
});
