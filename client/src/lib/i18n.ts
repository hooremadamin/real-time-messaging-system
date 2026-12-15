/**
 * Every word the app shows, in English and Arabic. Components never hold text
 * of their own: they call t(lang, key, values).
 *
 * Arabic counts follow the Arabic plural rules (Intl.PluralRules "ar"):
 * 1 عضو واحد, 2 عضوان, 3-10 أعضاء, 11-99 عضوًا, 100 عضو. Numbers are written
 * in the reader's digits (Arabic-Indic for Arabic) through Intl.NumberFormat.
 */
export type Lang = "en" | "ar";

export const LANGS: { id: Lang; label: string }[] = [
  { id: "en", label: "English" },
  { id: "ar", label: "العربية" },
];

type Vars = Record<string, string | number>;
type Entry = string | ((v: Vars, lang: Lang) => string);

/** Arabic words for a counted noun: [one, two, few (3-10), many (11-99), other (100, 1000...)]. */
function arabicCount(n: number, forms: [string, string, string, string, string], zero: string): string {
  const num = formatNumber(n, "ar");
  switch (new Intl.PluralRules("ar").select(n)) {
    case "zero":
      return zero;
    case "one":
      return forms[0];
    case "two":
      return forms[1];
    case "few":
      return `${num} ${forms[2]}`;
    case "many":
      return `${num} ${forms[3]}`;
    default:
      return `${num} ${forms[4]}`;
  }
}

const n = (v: Vars, key: string) => Number(v[key] ?? 0);

const en = {
  appName: "Pulse",
  tagline: "Chat with your classmates on this Wi-Fi.",
  // The brand's signature line. Shown in the browser tab when messages arrive while you look away.
  signature: "You just got a Pulse!",
  tabUnread: (v) => `(${n(v, "count")}) You just got a Pulse!`,

  // ---- login
  loginTab: "Log in",
  registerTab: "Create account",
  username: "Username",
  usernameHint: "3–32 letters, numbers, _ . or -",
  password: "Password",
  passwordHint: "At least 6 characters",
  displayName: "Your name",
  displayNameHint: "The name others see. You can leave it empty.",
  loginButton: "Log in",
  registerButton: "Create account",
  working: "Please wait…",
  showPassword: "Show password",
  hidePassword: "Hide password",
  sessionExpired: "Your login has expired. Please log in again.",

  // ---- errors (plain words, one sentence each)
  errWrongLogin: "Wrong username or password.",
  errUsernameTaken: "That username is taken. Try another one.",
  errInvalidInput: "Please check the fields marked below.",
  errNetwork: "Can't reach the server. Make sure this phone is on the same Wi-Fi as the laptop running it.",
  errNotMember: "You are not in this chat any more.",
  errForbidden: "Only the group's owner or admins can do that.",
  errNotFound: "This chat no longer exists.",
  errServer: "Something went wrong on the server. Try again in a moment.",
  tryAgain: "Try again",

  // ---- connection
  online: "Online",
  connecting: "Connecting…",
  offline: "Offline",
  offlineBanner: "You're offline. Messages you write are kept on this phone and sent when you're back.",
  connectingBanner: "Reconnecting to the server…",
  waitingToSend: (v) => (n(v, "count") === 1 ? "1 message waiting to send." : `${n(v, "count")} messages waiting to send.`),

  // ---- chat list
  chats: "Chats",
  newChat: "New chat",
  settings: "Settings",
  noChatsTitle: "No chats yet",
  noChatsBody: "Tap “New chat” to message someone or start a group.",
  you: "You",
  noMessagesYet: "No messages yet",
  unread: (v) => (n(v, "count") === 1 ? "1 unread message" : `${n(v, "count")} unread messages`),
  group: "Group",
  pickChat: "Pick a chat on the left, or start a new one.",

  // ---- chat
  back: "Back to chats",
  chatInfo: "Chat details",
  members: (v) => (n(v, "count") === 1 ? "1 member" : `${n(v, "count")} members`),
  writeMessage: "Write a message",
  send: "Send",
  sendHint: "Enter sends. Shift+Enter starts a new line.",
  tooLong: (v) => `Too long: ${v.count} of ${v.max} characters.`,
  sayHello: "No messages yet. Say hello!",
  loadEarlier: "Show earlier messages",
  loadingEarlier: "Loading…",
  today: "Today",
  yesterday: "Yesterday",
  sending: "Sending…",
  sent: "Sent",
  delivered: "Delivered",
  deliveredPartly: (v) => `Delivered to ${v.done} of ${v.total}`,
  notSent: "Not sent",
  retry: "Retry",
  remove: "Remove",
  sentExplain: "Sent: the server has saved it.",
  deliveredExplain: "Delivered: it reached their phone.",
  newMessages: "New messages below",

  // ---- new chat sheet
  person: "Person",
  newGroup: "New group",
  joinGroup: "Join a group",
  searchPeople: "Search by name or username",
  noPeople: "Nobody matches. Ask them to create an account first.",
  groupName: "Group name",
  groupNameHint: "For example: CSEN503 team",
  addPeople: "Add people",
  createGroup: (v) => (n(v, "count") === 0 ? "Create group (just you)" : `Create group with ${n(v, "count")} ${n(v, "count") === 1 ? "person" : "people"}`),
  searchGroups: "Search groups",
  noGroups: "No groups to join yet.",
  join: "Join",
  joined: "You're in",
  close: "Close",

  // ---- chat details
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  leaveGroup: "Leave group",
  leaveConfirm: "Leave this group? You will stop getting its messages.",
  add: "Add",
  onlyAdminsAdd: "Only the owner or admins can add people.",
  directWith: (v) => `Private chat with ${v.name}`,
  directExplain: "Only the two of you can read this chat.",
  groupExplain: "Everyone in the list below can read this chat.",

  // ---- settings
  account: "Account",
  loggedInAs: (v) => `Logged in as ${v.name} (@${v.username})`,
  logOut: "Log out",
  language: "Language",
  protocol: "Message format",
  protocolJson: "JSON (text, easy to read)",
  protocolCustom: "Custom binary (smaller)",
  protocolEffect: (v) => `A 20-letter message takes ${v.size} bytes in this format (${v.other} bytes in the other one).`,
  connection: "Connection",
  roundTrip: (v) => `Round trip to the server: ${v.ms} ms (measured with a ping just now).`,
  roundTripUnknown: "Round trip to the server: measured after a few seconds online.",
  dashboard: "Open the server dashboard",
  howItWorks: "How delivery works",
  howSending: "Sending… — the message is on this phone and on its way.",
  howSent: "Sent — the server saved it in the database, so it can't be lost now.",
  howDelivered: "Delivered — the other person's phone received it.",
  howNotSent: "Not sent — the server didn't confirm it after several tries. Tap Retry.",
  howOffline: "Offline — what you write waits on this phone. When the connection is back, it is sent and you get everything you missed, in order, with nothing shown twice.",
} satisfies Record<string, Entry>;

export type Key = keyof typeof en;

const ar: Record<Key, Entry> = {
  appName: "نبض",
  tagline: "تواصل مع زملائك على شبكة الواي فاي نفسها.",
  signature: "وصلتك نبضة!",
  tabUnread: (v) => `(${formatNumber(n(v, "count"), "ar")}) وصلتك نبضة!`,

  loginTab: "تسجيل الدخول",
  registerTab: "إنشاء حساب",
  username: "اسم المستخدم",
  usernameHint: "من 3 إلى 32 حرفًا أو رقمًا أو _ . -",
  password: "كلمة المرور",
  passwordHint: "6 أحرف على الأقل",
  displayName: "اسمك",
  displayNameHint: "الاسم الذي يراه الآخرون. يمكنك تركه فارغًا.",
  loginButton: "تسجيل الدخول",
  registerButton: "إنشاء الحساب",
  working: "انتظر قليلًا…",
  showPassword: "إظهار كلمة المرور",
  hidePassword: "إخفاء كلمة المرور",
  sessionExpired: "انتهت صلاحية تسجيل دخولك. سجّل الدخول مرة أخرى.",

  errWrongLogin: "اسم المستخدم أو كلمة المرور غير صحيحة.",
  errUsernameTaken: "اسم المستخدم هذا مستخدم بالفعل. جرّب اسمًا آخر.",
  errInvalidInput: "راجع الخانات المحددة بالأسفل.",
  errNetwork: "تعذّر الوصول إلى الخادم. تأكد أن هذا الهاتف متصل بشبكة الواي فاي نفسها التي يتصل بها الحاسوب المشغّل للخادم.",
  errNotMember: "لم تعد عضوًا في هذه المحادثة.",
  errForbidden: "هذا متاح لمالك المجموعة أو مشرفيها فقط.",
  errNotFound: "هذه المحادثة لم تعد موجودة.",
  errServer: "حدث خطأ في الخادم. حاول مرة أخرى بعد قليل.",
  tryAgain: "حاول مرة أخرى",

  online: "متصل",
  connecting: "جارٍ الاتصال…",
  offline: "غير متصل",
  offlineBanner: "أنت غير متصل. ما تكتبه يُحفظ على هذا الهاتف ويُرسل عند عودة الاتصال.",
  connectingBanner: "جارٍ إعادة الاتصال بالخادم…",
  waitingToSend: (v) => `${arabicCount(n(v, "count"), ["رسالة واحدة", "رسالتان", "رسائل", "رسالة", "رسالة"], "لا رسائل")} في انتظار الإرسال.`,

  chats: "المحادثات",
  newChat: "محادثة جديدة",
  settings: "الإعدادات",
  noChatsTitle: "لا توجد محادثات بعد",
  noChatsBody: "اضغط «محادثة جديدة» لمراسلة شخص أو إنشاء مجموعة.",
  you: "أنت",
  noMessagesYet: "لا توجد رسائل بعد",
  unread: (v) => `${arabicCount(n(v, "count"), ["رسالة واحدة", "رسالتان", "رسائل", "رسالة", "رسالة"], "لا رسائل")} غير مقروءة`,
  group: "مجموعة",
  pickChat: "اختر محادثة من القائمة، أو ابدأ محادثة جديدة.",

  back: "العودة إلى المحادثات",
  chatInfo: "تفاصيل المحادثة",
  members: (v) => arabicCount(n(v, "count"), ["عضو واحد", "عضوان", "أعضاء", "عضوًا", "عضو"], "لا أعضاء"),
  writeMessage: "اكتب رسالة",
  send: "إرسال",
  sendHint: "Enter للإرسال، و Shift+Enter لسطر جديد.",
  tooLong: (v) => `الرسالة طويلة جدًا: ${formatNumber(Number(v.count), "ar")} من ${formatNumber(Number(v.max), "ar")} حرف.`,
  sayHello: "لا توجد رسائل بعد. ابدأ بالتحية!",
  loadEarlier: "عرض الرسائل الأقدم",
  loadingEarlier: "جارٍ التحميل…",
  today: "اليوم",
  yesterday: "أمس",
  sending: "جارٍ الإرسال…",
  sent: "أُرسلت",
  delivered: "وصلت",
  deliveredPartly: (v) => `وصلت إلى ${formatNumber(Number(v.done), "ar")} من ${formatNumber(Number(v.total), "ar")}`,
  notSent: "لم تُرسل",
  retry: "أعد المحاولة",
  remove: "احذف",
  sentExplain: "أُرسلت: حفظها الخادم.",
  deliveredExplain: "وصلت: استلمها هاتفه.",
  newMessages: "رسائل جديدة بالأسفل",

  person: "شخص",
  newGroup: "مجموعة جديدة",
  joinGroup: "الانضمام لمجموعة",
  searchPeople: "ابحث بالاسم أو اسم المستخدم",
  noPeople: "لا أحد بهذا الاسم. اطلب منه إنشاء حساب أولًا.",
  groupName: "اسم المجموعة",
  groupNameHint: "مثلًا: فريق CSEN503",
  addPeople: "أضف أشخاصًا",
  createGroup: (v) =>
    n(v, "count") === 0 ? "إنشاء المجموعة (أنت فقط)" : `إنشاء المجموعة مع ${arabicCount(n(v, "count"), ["شخص واحد", "شخصين", "أشخاص", "شخصًا", "شخص"], "")}`,
  searchGroups: "ابحث عن مجموعة",
  noGroups: "لا توجد مجموعات للانضمام بعد.",
  join: "انضم",
  joined: "أنت عضو",
  close: "إغلاق",

  owner: "المالك",
  admin: "مشرف",
  member: "عضو",
  leaveGroup: "مغادرة المجموعة",
  leaveConfirm: "هل تريد مغادرة هذه المجموعة؟ لن تصلك رسائلها بعد ذلك.",
  add: "أضف",
  onlyAdminsAdd: "إضافة الأشخاص متاحة لمالك المجموعة أو مشرفيها فقط.",
  directWith: (v) => `محادثة خاصة مع ${v.name}`,
  directExplain: "لا يقرأ هذه المحادثة إلا أنتما الاثنان.",
  groupExplain: "كل من في القائمة بالأسفل يمكنه قراءة هذه المحادثة.",

  account: "الحساب",
  loggedInAs: (v) => `مسجّل الدخول باسم ${v.name} (@${v.username})`,
  logOut: "تسجيل الخروج",
  language: "اللغة",
  protocol: "صيغة الرسائل",
  protocolJson: "JSON (نص سهل القراءة)",
  protocolCustom: "صيغة ثنائية خاصة (أصغر حجمًا)",
  protocolEffect: (v) =>
    `رسالة من 20 حرفًا تشغل ${formatNumber(Number(v.size), "ar")} بايت بهذه الصيغة (و${formatNumber(Number(v.other), "ar")} بايت بالصيغة الأخرى).`,
  connection: "الاتصال",
  roundTrip: (v) => `زمن الذهاب والعودة إلى الخادم: ${formatNumber(Number(v.ms), "ar")} مللي ثانية (قيس الآن بإشارة ping).`,
  roundTripUnknown: "زمن الذهاب والعودة إلى الخادم: يُقاس بعد ثوانٍ من الاتصال.",
  dashboard: "افتح لوحة متابعة الخادم",
  howItWorks: "كيف تصل الرسائل",
  howSending: "جارٍ الإرسال… — الرسالة على هذا الهاتف وفي طريقها.",
  howSent: "أُرسلت — حفظها الخادم في قاعدة البيانات، فلا يمكن أن تضيع الآن.",
  howDelivered: "وصلت — استلمها هاتف الطرف الآخر.",
  howNotSent: "لم تُرسل — لم يؤكدها الخادم بعد عدة محاولات. اضغط «أعد المحاولة».",
  howOffline: "غير متصل — ما تكتبه ينتظر على هذا الهاتف. عند عودة الاتصال يُرسل، وتصلك كل الرسائل التي فاتتك بالترتيب ودون تكرار.",
};

const dictionaries: Record<Lang, Record<Key, Entry>> = { en, ar };

export function t(lang: Lang, key: Key, vars: Vars = {}): string {
  const entry = dictionaries[lang][key];
  if (typeof entry === "function") return entry(vars, lang);
  return entry.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}

export const localeOf = (lang: Lang) => (lang === "ar" ? "ar-EG" : "en-GB");

export function formatNumber(value: number, lang: Lang): string {
  return new Intl.NumberFormat(localeOf(lang)).format(value);
}

/** "14:05" / "٢:٠٥ م" */
export function formatTime(ts: number, lang: Lang): string {
  return new Intl.DateTimeFormat(localeOf(lang), { hour: "numeric", minute: "2-digit" }).format(ts);
}

/** "Today", "Yesterday", or a date such as "Mon 14 Dec". */
export function formatDay(ts: number, lang: Lang, now = Date.now()): string {
  const day = (x: number) => {
    const d = new Date(x);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const diffDays = Math.round((day(now) - day(ts)) / 86_400_000);
  if (diffDays === 0) return t(lang, "today");
  if (diffDays === 1) return t(lang, "yesterday");
  return new Intl.DateTimeFormat(localeOf(lang), { weekday: "short", day: "numeric", month: "short" }).format(ts);
}

/** Time for the chat list: the time today, the weekday this week, otherwise the date. */
export function formatListTime(ts: number, lang: Lang, now = Date.now()): string {
  const day = formatDay(ts, lang, now);
  if (day === t(lang, "today")) return formatTime(ts, lang);
  if (day === t(lang, "yesterday")) return day;
  const days = (now - ts) / 86_400_000;
  const opts: Intl.DateTimeFormatOptions = days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" };
  return new Intl.DateTimeFormat(localeOf(lang), opts).format(ts);
}
