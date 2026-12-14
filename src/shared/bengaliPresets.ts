import type { AiTrainingItem } from './types.ts';

export interface BengaliTrainingPreset {
  idSuffix: string;
  label: string;
  category: AiTrainingItem['category'];
  question: string;
  answer: string;
}

export const LEGACY_ENGLISH_FALLBACK =
  'If a caller asks something not covered in the training list, politely say you will check with the support team or offer to transfer them to a human representative.';

export const DEFAULT_BENGALI_FALLBACK =
  'দুঃখিত, এই বিষয়টি সম্পর্কে আমার কাছে সরাসরি তথ্য নেই। আমি আপনার অনুরোধটি আমাদের সাপোর্ট টিমকে জানিয়ে দিচ্ছি, অথবা চাইলে এখনই আমাদের একজন প্রতিনিধির সাথে কথা বলিয়ে দিচ্ছি।';

export const BENGALI_ISP_TRAINING_PRESETS: BengaliTrainingPreset[] = [
  {
    idSuffix: 'bn_payment',
    label: 'বিল পরিশোধ (বিকাশ/নগদ)',
    category: 'billing',
    question:
      'বিল কিভাবে পরিশোধ করবো | বিকাশ নাম্বার কত | নগদ নাম্বার কত | পেমেন্ট করার নিয়ম | bill kivabe dibo | bkash number koto | nagad number',
    answer:
      'আমাদের বিকাশ বা নগদে রেফারেন্সে আপনার PPPoE ইউজারনেম দিয়ে পেমেন্ট করতে পারবেন। পেমেন্ট করার পর TrxID-টি এখানে বলুন বা হোয়াটসঅ্যাপে পাঠিয়ে দিন, ৫ মিনিটের মধ্যে লাইন অটো রিনিউ হয়ে যাবে।',
  },
  {
    idSuffix: 'bn_no_net',
    label: 'নেট চলছে না / ডাউন',
    category: 'support',
    question:
      'নেট চলছে না | ইন্টারনেট নাই | লাইন বন্ধ কেন | নেট পাচ্ছি না | ইন্টারনেট ডাউন | net cholche na | net nai | internet bondho | line off',
    answer:
      'দুঃখিত সমস্যার জন্য। আপনার রাউটার ও ONU-তে লাল বাতি (LOS) জ্বলছে কিনা দেখুন এবং অনুগ্রহ করে আপনার PPPoE ইউজারনেম বা মোবাইল নম্বরটি বলুন, আমি এখনই লাইন চেক করে টেকনিশিয়ান টিকেট পাঠাচ্ছি।',
  },
  {
    idSuffix: 'bn_red_light',
    label: 'লাল বাতি / LOS সমস্যা',
    category: 'support',
    question:
      'লাল বাতি জ্বলছে | লস দেখাচ্ছে | লাল আলো জ্বলছে | তার ছিড়ে গেছে | ফাইবার কাটা | lal bati jolche | los light | red light | fiber cut',
    answer:
      'ONU-তে লাল বাতি (LOS) জ্বলা মানে ফাইবার কেবল বা অপটিক্যাল সিগন্যালে সমস্যা হয়েছে। অনুগ্রহ করে ONU-র হলুদ/নীল ফাইবার পোর্টের তারটি ঠিকমতো লাগানো আছে কিনা দেখে নিন, আমি এখনই আপনার এরিয়ার টেকনিশিয়ানের কাছে জরুরি টিকেট পাঠিয়ে দিচ্ছি।',
  },
  {
    idSuffix: 'bn_slow_ping',
    label: 'নেট স্লো / বাফারিং / পিং',
    category: 'support',
    question:
      'নেট খুব স্লো | স্পিড কম | বাফারিং হচ্ছে | গেম খেলা যায় না | পিং বেশি | ইউটিউব চলে না | ফেসবুক লোড হয় না | net slow | speed kom | buffering | ping high',
    answer:
      'দুঃখিত, স্লো স্পিডের জন্য আপনার রাউটার ও ONU ১ মিনিট বন্ধ করে আবার চালু করে দেখুন। আর আপনার ইউজারনেম বা মোবাইল নম্বর দিলে আমি এখান থেকে আপনার লাইন রিফ্রেশ করে স্পিড চেক করে দিচ্ছি।',
  },
  {
    idSuffix: 'bn_packages_new',
    label: 'নতুন লাইন ও প্যাকেজ',
    category: 'sales',
    question:
      'নতুন লাইন নিতে চাই | ইন্টারনেট প্যাকেজ ও দাম কত | মাসিক বিল কত | কানেকশন চার্জ কত | কভারেজ আছে কিনা | notun line nibo | package price koto | new connection',
    answer:
      'আমাদের সাশ্রয়ী ফাইবার ইন্টারনেট প্যাকেজ রয়েছে এবং দ্রুত নতুন সংযোগ দেওয়া হয়। আপনার নাম, মোবাইল নম্বর এবং এলাকার ঠিকানা বলুন—আমি কভারেজ চেক করে আমাদের সেলস টিমকে জানাচ্ছি, খুব শীঘ্রই আপনার সাথে যোগাযোগ করা হবে।',
  },
  {
    idSuffix: 'bn_bill_check',
    label: 'বিল ও মেয়াদ চেক',
    category: 'billing',
    question:
      'আমার বিল কত | মেয়াদ কবে শেষ | কত টাকা বকেয়া | লাইন কি অ্যাক্টিভ | অ্যাকাউন্ট চেক | amar bill koto | meyad kobe sesh | due koto | status check',
    answer:
      'আপনার বর্তমান বিল, বকেয়া এবং মেয়াদ শেষের তারিখ চেক করতে অনুগ্রহ করে আপনার PPPoE ইউজারনেম অথবা নিবন্ধিত মোবাইল নম্বরটি বলুন।',
  },
  {
    idSuffix: 'bn_wifi_pass',
    label: 'ওয়াইফাই পাসওয়ার্ড ও রাউটার',
    category: 'support',
    question:
      'ওয়াইফাই পাসওয়ার্ড চেঞ্জ করবো | পাসওয়ার্ড ভুলে গেছি | রাউটার সেটআপ | ওয়াইফাই নাম পরিবর্তন | wifi password change | router setup',
    answer:
      'নিরাপত্তার কারণে আমরা সরাসরি পাসওয়ার্ড শেয়ার করি না। তবে ওয়াইফাই পাসওয়ার্ড পরিবর্তন বা রাউটার সেটআপে সহায়তার জন্য আপনার ইউজারনেম ও মোবাইল নম্বর দিন, আমাদের টেকনিক্যাল সাপোর্ট টিম আপনাকে গাইড করবে।',
  },
  {
    idSuffix: 'bn_router_change',
    label: 'রাউটার পরিবর্তন / MAC লক',
    category: 'support',
    question:
      'নতুন রাউটার লাগিয়েছি নেট আসে না | রাউটার চেঞ্জ করেছি | ম্যাক লক হয়ে গেছে | router change korsi | new router | mac lock',
    answer:
      'নতুন রাউটার লাগালে অনেক সময় সিকিউরিটির কারণে MAC লক হয়ে থাকে। আপনার PPPoE ইউজারনেম বা মোবাইল নম্বরটি দিন, আমি আপনার MAC বাইন্ডিং রিসেট করে দিচ্ছি যাতে নতুন রাউটারে সাথে সাথে নেট চালু হয়।',
  },
  {
    idSuffix: 'bn_office_hours',
    label: 'অফিসের ঠিকানা ও সময়',
    category: 'general',
    question:
      'আপনাদের অফিস কোথায় | অফিস কখন খোলা থাকে | কয়টা পর্যন্ত খোলা | সাপোর্ট টাইম | office kothay | office address | kokhon khola',
    answer:
      'আমাদের টেকনিক্যাল সাপোর্ট ও কল সেন্টার ২৪ ঘণ্টা খোলা থাকে এবং সরাসরি অফিস সার্ভিস সকাল ৯টা থেকে রাত ১০টা পর্যন্ত চালু থাকে। নির্দিষ্ট কোনো লোকেশনের টেকনিশিয়ান প্রয়োজন হলে আপনার এলাকার নাম বলুন।',
  },
  {
    idSuffix: 'bn_line_shift',
    label: 'বাসা পরিবর্তন / লাইন শিফট',
    category: 'general',
    question:
      'বাসা পরিবর্তন করবো | লাইন শিফট করতে চাই | কানেকশন ট্রান্সফার | basha change | line shift | relocation',
    answer:
      'লাইন শিফটিংয়ের জন্য আপনার বর্তমান ইউজারনেম, নতুন বাসার ঠিকানা এবং যোগাযোগের মোবাইল নম্বরটি দিন। আমাদের ফিল্ড টিম খুব দ্রুত নতুন ঠিকানায় লাইন স্থানান্তর করে দেবে।',
  },
  {
    idSuffix: 'bn_temp_hold',
    label: 'সাময়িক বন্ধ / পুনরায় চালু',
    category: 'billing',
    question:
      'লাইন সাময়িক বন্ধ রাখবো | লাইন আবার চালু করবো | রিকানেক্ট করতে চাই | line hold | reconnect | temporary off',
    answer:
      'লাইন সাময়িক বন্ধ রাখা বা পুনরায় চালু করার জন্য অনুগ্রহ করে আপনার PPPoE ইউজারনেম ও মোবাইল নম্বরটি বলুন, আমাদের বিলিং টিম আপনার অ্যাকাউন্টটি আপডেট করে দেবে।',
  },
  {
    idSuffix: 'bn_human_agent',
    label: 'মানুষের সাথে কথা (এজেন্ট)',
    category: 'policy',
    question:
      'মানুষের সাথে কথা বলবো | এজেন্ট দেন | ম্যানেজারের সাথে কথা বলতে চাই | অপারেটর | সরাসরি কথা বলবো | human agent | operator | talk to manager',
    answer:
      'অবশ্যই, আমি এখনই আপনাকে আমাদের সাপোর্ট প্রতিনিধির সাথে কানেক্ট করে দিচ্ছি। দয়া করে একটু লাইনে থাকুন।',
  },
];

export function buildDefaultBengaliTrainingItems(): AiTrainingItem[] {
  const nowIso = new Date().toISOString();
  return BENGALI_ISP_TRAINING_PRESETS.map((preset) => ({
    id: `qa_${preset.idSuffix}`,
    question: preset.question,
    answer: preset.answer,
    category: preset.category,
    enabled: true,
    updatedAt: nowIso,
  }));
}
