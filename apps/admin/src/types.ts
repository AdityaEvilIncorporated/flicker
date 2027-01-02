/** What `/api/admin/*` answers. Dates arrive as text. */
export type Me = {
  userId: string;
  name: string;
  level: 'superadmin' | 'admin';
  mayApprove: boolean;
  mayChangePrices: boolean;
  trialDaysMax: number;
  mayRecordPayments: boolean;
};

export type Release = 'soon' | 'beta' | 'live';
export type ListPrice = {
  dockId: string;
  /** Both null: no starting price. */
  pricePaise: number | null;
  floorPaise: number | null;
  release: Release;
};
export type SetupListPrice = { pricePaise: number; floorPaise: number } | null;
export type Kind = 'paid' | 'trial' | 'free';
export type Line = {
  dockId: string;
  kind: Kind;
  pricePaise: number;
  trialEndsAt: string | null;
  since: string;
  on: boolean;
  /** Taken away after this day. */
  lastDay: string | null;
};

/** As the owner gave them. Null: not given yet. A GSTIN of null: not registered, as they say. */
export type Legal = {
  legalName: string;
  address: string;
  gstin: string | null;
  fssai: string | null;
} | null;

export type RequestRow = {
  id: string;
  name: string;
  city: string | null;
  state: 'new' | 'question';
  businessType: string | null;
  dockIds: string[];
  answered: boolean;
  createdAt: string;
};
export type RequestPage = Omit<RequestRow, 'state' | 'answered'> & {
  state: 'new' | 'question' | 'approved' | 'declined';
  contactName: string;
  contactEmail: string;
  contactPhone: string | null;
  question: string | null;
  answer: string | null;
  declineReason: string | null;
  legal: Legal;
  list: ListPrice[];
  setupList: SetupListPrice;
  seen: string | null;
};

export type Status = 'pending' | 'active' | 'suspended' | 'closed';
export type RestaurantRow = {
  id: string;
  name: string;
  city: string | null;
  status: Status;
  nowPaise: number;
  afterTrialsPaise: number;
  onTrial: boolean;
};
export type Advice = { restaurantId: string; name: string; note: string; by: string; at: string };
export type RestaurantPage = Omit<RestaurantRow, 'onTrial'> & {
  createdAt: string;
  legal: Legal;
  lines: Line[];
  list: ListPrice[];
  /** Paid once. `seen` is null when none was ever set. */
  setup: { seen: string | null; pricePaise: number; paidPaise: number };
  setupList: SetupListPrice;
  stopped: string[];
  ordering: { here: OrderingStop; everywhere: OrderingStop };
  /** WhatsApp messages that go out without staff. */
  messages: {
    limit: number;
    sent: number;
    /** Of our number. Null while there is none that works. */
    phone: string | null;
    problem: string | null;
  };
  seen: string | null;
  suspendAdvice: Advice | null;
};
export type Entry = {
  id: string;
  at: string;
  by: string | null;
  action: string;
  details: Record<string, unknown>;
  note: string | null;
};
export type PrivateData = {
  until: string;
  outlets: { id: string; name: string }[];
  devices: { id: string; name: string; createdAt: string; lastSeenAt: string | null }[];
  staff: { id: string; name: string; role: string; active: boolean }[];
  activity: {
    id: string;
    at: string;
    kind: 'staff' | 'owner' | 'platform';
    name: string | null;
    action: string;
    amountPaise: number | null;
  }[];
};

/** Null: ordering in the app is on. Who and why are null for someone who may not read them. */
export type OrderingStop = { since: string; by: string | null; reason: string | null } | null;

/** Written in a form of the public site. */
export type Message = {
  id: string;
  about: 'contact' | 'demo' | 'pricing' | 'help';
  name: string;
  /** A phone number or an email address. */
  reach: string;
  restaurant: string | null;
  message: string | null;
  createdAt: string;
  doneAt: string | null;
};

export type HomePage = {
  /** How many wait for an answer. */
  messages: number;
  ordering: {
    everywhere: OrderingStop;
    restaurants: { id: string; name: string; since: string }[];
  };
  requests: Pick<RequestRow, 'id' | 'name' | 'city' | 'state' | 'createdAt'>[];
  activeRestaurants: number;
  totalPaise: number;
  suspendAdvice: Advice[];
  trialsEnding: { restaurantId: string; name: string; dockId: string; trialEndsAt: string }[];
  stopped: string[];
  /** Not paid. `readOnlyFrom` is null until the owner was told. */
  unpaid: { restaurantId: string; name: string; dueFrom: string; readOnlyFrom: string | null }[];
  faultsOk: boolean;
  /** False when the last good backup is more than a day old. */
  backupsOk: boolean;
};

export type MemberRow = Me & {
  email: string;
  twoStep: boolean;
  active: boolean;
  tenantIds: string[];
  /** When their rights were last changed. Sent back with the next change. */
  seen: string;
};

export type HealthPage = {
  databases: { control: 'ok' | 'failed'; data: 'ok' | 'failed' };
  backups: { lastGood: string | null; old: boolean; runs: { at: string; ok: boolean }[] } | null;
  report: {
    since: string;
    ok: boolean;
    faults: {
      event: string;
      errorCode?: string;
      pgCode?: string;
      route?: string;
      dockId?: string;
      eventType?: string;
      screen?: string;
      count: number;
      lastAt: string;
    }[];
  } | null;
};

export type Payment = {
  id: string;
  amountPaise: number;
  paidOn: string;
  reference: string;
  /** The part of it for the setup cost. */
  setupPaise: number;
  /** Null: for the setup cost alone. */
  from: string | null;
  to: string | null;
  note: string | null;
  by: string | null;
  replaced: boolean;
};
export type Account = {
  paidUntil: string | null;
  due: { from: string; months: number; paise: number; setupPaise: number } | null;
  countdown: {
    toldOn: string | null;
    readOnlyFrom: string | null;
    extraUntil: string | null;
  } | null;
  /** What the owner agreed to pay. */
  monthPaise: number;
  /** The newest price, while it waits for the owner's yes. */
  offeredPaise: number | null;
  setup: {
    paise: number;
    paidPaise: number;
    offeredPaise: number | null;
    /** When our team began it. */
    startedAt: string | null;
  };
  payments: Payment[];
};

/** `GET /api/admin/pay`. */
export type OnlinePayments = {
  /** Null: the server has no keys for the payment service. */
  mode: 'test' | 'live' | null;
  lastMessageAt: string | null;
  settings: { cardAutopay: boolean; upiAutopay: boolean; oneTime: boolean; realCharges: boolean };
  /** The last try failed too, and it is still due. */
  failed: { restaurantId: string; restaurant: string; paise: number; reason: string | null }[];
  /** Autopay that the bank ended, without a new one since. */
  ended: { restaurantId: string; restaurant: string; on: string }[];
  /** Money for something that was paid already, and not sent back yet. */
  paidTwice: { restaurantId: string; restaurant: string; id: string; paise: number }[];
  failedRefunds: { restaurantId: string; restaurant: string; orderId: string; paise: number }[];
};
export type OnlineOrder = {
  id: string;
  test: boolean;
  kind: 'once' | 'approval' | 'monthly';
  status: 'waiting' | 'charging' | 'paid' | 'failed';
  paise: number;
  setupPaise: number;
  from: string | null;
  to: string | null;
  chargeAt: string | null;
  attempt: number;
  at: string;
  reference: string | null;
  reason: string | null;
  counted: boolean | null;
  refunds: {
    id: string;
    paise: number;
    part: 'all' | 'setup';
    status: 'asked' | 'sent' | 'done' | 'failed';
    note: string | null;
    at: string;
  }[];
};
/** `GET /api/admin/restaurants/:id/pay`. */
export type RestaurantPay = {
  autopay: {
    method: 'card' | 'upi';
    last4: string | null;
    network: string | null;
    maxPaise: number;
    paused: boolean;
    test: boolean;
  } | null;
  ended: { by: 'owner' | 'bank' | 'replaced'; at: string } | null;
  /** The newest approval that was paid for, when the bank has not said yes to it. */
  unapproved: { refused: boolean; reason: string | null; at: string } | null;
  orders: OnlineOrder[];
};

export type AgreedFeature = { dock: string; name: string; kind: Kind; trialEndsAt: string | null };
export type AgreementsPage = {
  /** A price the owner has not said yes to. */
  texts: { page: string; number: number; startsOn: string }[];
  waiting: { since: string; monthPaise: number; setupPaise: number | null } | null;
  entries: {
    id: string;
    acceptedAt: string;
    acceptedEmail: string;
    features: AgreedFeature[];
    monthPaise: number;
    afterTrialsPaise: number;
    setupPaise: number;
    signatory: string | null;
    notes: string | null;
    versions: { terms: number; privacy: number; refunds: number | null };
  }[];
  signup: { at: string; email: string; terms: string | null; privacy: string | null } | null;
};
