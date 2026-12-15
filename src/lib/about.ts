// Texts of the About page (/about), editable in Admin › About. Saved values (settings key "about") override these
// defaults field by field; an empty field falls back to the default. Lists are one item per line.

export const ABOUT_DEFAULTS = {
  heroKicker: 'درباره‌ی ما · فروشگاه اینترنتی تینتد (Tinted)',
  heroTitle: 'زیبایی، با انتخابی\nآگاهانه و مطمئن',
  heroText: 'در تینتد (Tinted) باور داریم مراقبت از پوست و مو، فراتر از یک خرید روزمره است؛ انتخابی شخصی است که تنها با شناخت درست نیازهای پوست، دسترسی به محصولات باکیفیت و اطمینان از اصالت کالا نتیجه می‌دهد.',
  storyKicker: 'داستان ما',
  storyTitle: 'از شبکه‌های اجتماعی تا وب‌سایت رسمی',
  storyText: 'داستان تینتد از سه سال پیش در شبکه‌های اجتماعی آغاز شد. در این سه سال، با معرفی تخصصی محصولات آرایشی و مراقبتی، ارائه مشاوره صادقانه و همراهی قدم‌به‌قدم با هزاران مشتری، تلاش کردیم تجربه‌ای متفاوت و قابل اعتماد از خرید آنلاین محصولات زیبایی بسازیم. امروز، با راه‌اندازی وب‌سایت رسمی تینتد، این مسیر را در بستری حرفه‌ای‌تر ادامه می‌دهیم تا دسترسی شما به محصولات محبوبتان سریع‌تر و خریدتان آسان‌تر باشد.',
  /** "value | label" per line; the founding year from Admin › Settings is added after them. */
  stats: '۳ سال | همراهی با مشتریان در شبکه‌های اجتماعی\nهزاران | مشتری که قدم‌به‌قدم همراهشان بوده‌ایم\n۱۰۰٪ | ضمانت اصالت کالا',
  authenticTitle: 'خرید محصولات آرایشی و مراقبت پوست اورجینال از برندهای معتبر',
  /** Paragraphs separated by a blank line. */
  authenticText: 'دغدغه همیشگی خریداران لوازم آرایشی، تشخیص کالای اصل از نمونه تقلبی است. در تینتد، اصالت کالا یک شعار نیست، بلکه خط قرمز ماست. ما مجموعه‌ای گلچین‌شده از محصولات مراقبت از پوست، مراقبت از مو و لوازم آرایشی را از برندهای معتبر جهانی و خوش‌نام در اختیار شما قرار می‌دهیم.\n\nتمامی محصولات موجود در تینتد با وسواس بالا از نظر سلامت فیزیکی، شرایط نگهداری استاندارد و تاریخ مصرف معتبر بررسی می‌شوند و با ضمانت کامل اصالت کالا به دست شما می‌رسند.',
  adviceTitle: 'مشاوره و انتخاب آگاهانه؛ فراتر از یک فروشگاه',
  adviceIntro: 'ما معتقدیم بهترین محصول مراقبتی، لزوماً گران‌ترین محصول نیست؛ بلکه محصولی است که دقیقاً با تایپ پوستی، شرایط مو و دغدغه‌های شما سازگار باشد. به همین دلیل، پیش از آنکه فروشنده باشیم، راهنمای شما هستیم. در صفحه هر محصول، اطلاعات شفاف و کاربردی شامل موارد زیر را در اختیارتان قرار می‌دهیم:',
  /** One item per line. */
  adviceList: 'بررسی ترکیبات مؤثر (اکتیوها) و ویژگی‌های کلیدی محصول\nکاربرد دقیق و مناسب بودن برای هر نوع پوست و مو\nنحوه صحیح مصرف و ترتیب استفاده در روتین روزانه\nمشخصات کامل برند و کشور مبدأ',
  adviceOutro: 'علاوه بر این، تیم پشتیبانی تینتد پیش از خرید پاسخگوی سؤالات شماست تا با آگاهی کامل و متناسب با بودجه خود انتخاب کنید.',
  commitTitle: 'چرا مشتریان تینتد را انتخاب می‌کنند؟',
  commitIntro: 'اعتمادی که طی سه سال فعالیت مستمر در فضای مجازی به دست آورده‌ایم، ارزشمندترین سرمایه ماست. تعهدات تینتد به شما در تمام مراحل خرید عبارت‌اند از:',
  /** "title: description" per line. */
  commitments: 'ضمانت اصالت کالا: تضمین اورجینال بودن تمامی محصولات و بازگشت وجه در صورت اثبات عدم اصالت.\nشفافیت کامل در مشخصات و تاریخ مصرف: ارائه دقیق اطلاعات تولید، انقضا و ویژگی‌های هر کالا پیش از خرید.\nبسته‌بندی ایمن و استاندارد: محافظت اصولی از محصولات حساس و شیشه‌ای برای رسیدن سالم سفارش به دست شما.\nقیمت‌گذاری منصفانه: حذف واسطه‌های غیرضروری برای ارائه محصولات اورجینال با مناسب‌ترین قیمت ممکن.\nپشتیبانی واقعی پیش و پس از خرید: پاسخگویی سریع و مسئولانه از لحظه انتخاب محصول تا تحویل بسته.',
  closingTitle: 'همراه شما در مسیر زیبایی و سلامت پوست',
  closingText: 'سه سال همراهی و اعتماد شما، پشتوانه امروز ما در فروشگاه اینترنتی تینتد است. ما متعهدیم با به‌روزرسانی مداوم سبد محصولات و ارتقای کیفیت خدمات، تجربه‌ای لذت‌بخش، شفاف و مطمئن از خرید اینترنتی لوازم آرایشی و بهداشتی برایتان رقم بزنیم.',
  closingTagline: 'تینتد؛ زیبایی در جزئیات، اعتماد در انتخاب.',
};

export type About = typeof ABOUT_DEFAULTS;
export type AboutKey = keyof About;

/** Admin form: field labels, grouped by page section. "rows" > 1 means a textarea. */
export const ABOUT_FIELDS: { section: string; fields: [AboutKey, string, number][] }[] = [
  { section: 'بالای صفحه', fields: [['heroKicker', 'متن کوچک بالای عنوان', 1], ['heroTitle', 'عنوان (هر خط، یک سطر)', 2], ['heroText', 'متن', 4]] },
  { section: 'داستان ما (نوار مشکی)', fields: [['storyKicker', 'متن کوچک', 1], ['storyTitle', 'عنوان', 1], ['storyText', 'متن', 5], ['stats', 'آمارها (هر خط: عدد | توضیح)', 4]] },
  { section: 'اصالت کالا', fields: [['authenticTitle', 'عنوان', 1], ['authenticText', 'متن (پاراگراف‌ها را با یک خط خالی جدا کنید)', 6]] },
  { section: 'مشاوره', fields: [['adviceTitle', 'عنوان', 1], ['adviceIntro', 'متن پیش از فهرست', 4], ['adviceList', 'فهرست (هر خط یک مورد)', 5], ['adviceOutro', 'متن پس از فهرست', 3]] },
  { section: 'تعهدات (بخش صورتی)', fields: [['commitTitle', 'عنوان', 1], ['commitIntro', 'متن', 3], ['commitments', 'تعهدها (هر خط: عنوان: توضیح)', 7]] },
  { section: 'پایان صفحه', fields: [['closingTitle', 'عنوان', 1], ['closingText', 'متن', 4], ['closingTagline', 'جمله‌ی پایانی', 1]] },
];

/** Defaults with the saved fields that are not empty. */
export const aboutTexts = (saved: Partial<About> | undefined): About => ({
  ...ABOUT_DEFAULTS,
  ...Object.fromEntries(Object.entries(saved ?? {}).filter(([k, v]) => k in ABOUT_DEFAULTS && typeof v === 'string' && v.trim())),
});

export const lines = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean);
export const paragraphs = (t: string) => t.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
/** Splits "head<sep>rest" at the first separator; no separator = all head. */
export const splitAt = (t: string, sep: string): [string, string] => {
  const i = t.indexOf(sep);
  return i < 0 ? [t.trim(), ''] : [t.slice(0, i).trim(), t.slice(i + sep.length).trim()];
};
