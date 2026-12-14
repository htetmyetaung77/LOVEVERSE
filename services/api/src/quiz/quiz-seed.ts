import { QuizCategory, QuizQuestionType } from '@prisma/client';

export interface QuizOption {
  id: string;
  labelMy: string;
  labelEn: string;
}

export interface QuizSeedQuestion {
  category: QuizCategory;
  textMy: string;
  textEn: string;
  type: QuizQuestionType;
  options: QuizOption[];
  sortOrder: number;
}

const q = (
  sortOrder: number,
  category: QuizCategory,
  type: QuizQuestionType,
  textMy: string,
  textEn: string,
  options: [string, string, string][],
): QuizSeedQuestion => ({
  sortOrder,
  category,
  type,
  textMy,
  textEn,
  options: options.map(([id, labelMy, labelEn]) => ({ id, labelMy, labelEn })),
});

/**
 * Default compatibility-quiz questions: 18 total, 3 per category,
 * bilingual (Myanmar/English), 4 options each, mix of SINGLE/MULTI.
 * Inserted by QuizService only when quiz_questions is empty, so
 * admin edits/additions afterwards are never overwritten.
 */
export const QUIZ_SEED_QUESTIONS: QuizSeedQuestion[] = [
  // ---- PERSONALITY -------------------------------------------------
  q(
    1,
    'PERSONALITY',
    'SINGLE',
    'အားလပ်ရက်မှာ ဘယ်လိုအချိန်ဖြုန်းရတာ ကြိုက်လဲ?',
    'How do you like to spend your free time?',
    [
      ['friends', 'သူငယ်ချင်းတွေနဲ့ အပြင်ထွက်', 'Going out with friends'],
      ['home', 'အိမ်မှာ အေးအေးဆေးဆေး အနားယူ', 'Relaxing quietly at home'],
      ['nature', 'သဘာဝထဲ ခရီးသွား', 'Traveling in nature'],
      ['creative', 'ဖန်တီးမှုဝါသနာတွေ လုပ်', 'Creative hobbies'],
    ],
  ),
  q(
    2,
    'PERSONALITY',
    'SINGLE',
    'လူအများနဲ့ တွေ့ဆုံရတဲ့အခါ သင်က ဘယ်လိုလူမျိုးလဲ?',
    'In social situations, you are usually…',
    [
      ['outgoing', 'ပွင့်လင်းပြီး စကားများတယ်', 'Outgoing and talkative'],
      ['balanced', 'အခြေအနေပေါ် မူတည်တယ်', 'It depends on the situation'],
      ['quiet', 'တိတ်တိတ်ဆိတ်ဆိတ် နေတတ်တယ်', 'Quiet and reserved'],
      ['observer', 'နားထောင်ပြီး စောင့်ကြည့်တတ်တယ်', 'More of a listener and observer'],
    ],
  ),
  q(
    3,
    'PERSONALITY',
    'MULTI',
    'သင့်ကို အကောင်းဆုံး ဖော်ပြတဲ့ အရည်အချင်းတွေ ရွေးပါ',
    'Pick the traits that describe you best',
    [
      ['kind', 'ကြင်နာတတ်တယ်', 'Kind'],
      ['funny', 'ဟာသဉာဏ်ရှိတယ်', 'Funny'],
      ['ambitious', 'ရည်မှန်းချက်ကြီးတယ်', 'Ambitious'],
      ['calm', 'အေးဆေးတည်ငြိမ်တယ်', 'Calm'],
    ],
  ),
  // ---- INTERESTS ---------------------------------------------------
  q(4, 'INTERESTS', 'MULTI', 'ဝါသနာပါတဲ့ အရာတွေ ရွေးပါ', 'Pick the things you enjoy', [
    ['music', 'ဂီတ', 'Music'],
    ['movies', 'ရုပ်ရှင်', 'Movies'],
    ['sports', 'အားကစား', 'Sports'],
    ['books', 'စာအုပ်', 'Books'],
  ]),
  q(5, 'INTERESTS', 'SINGLE', 'ခရီးသွားရင် ဘယ်လိုပုံစံ ကြိုက်လဲ?', 'What is your travel style?', [
    ['adventure', 'စွန့်စားခန်းဆန်ဆန်', 'Adventure'],
    ['culture', 'ယဉ်ကျေးမှုနဲ့ သမိုင်း', 'Culture and history'],
    ['relax', 'အေးအေးဆေးဆေး အနားယူ', 'Relaxing'],
    ['food', 'အစားအသောက် စူးစမ်း', 'Trying new food'],
  ]),
  q(
    6,
    'INTERESTS',
    'MULTI',
    'အတူတူ လုပ်ချင်တဲ့ date အမျိုးအစားတွေ ရွေးပါ',
    'Pick date ideas you would enjoy together',
    [
      ['coffee', 'ကော်ဖီဆိုင်', 'Coffee shop'],
      ['dinner', 'ညစာအတူစား', 'Dinner together'],
      ['movie', 'ရုပ်ရှင်ကြည့်', 'Watching a movie'],
      ['walk', 'လမ်းလျှောက် အပန်းဖြေ', 'A relaxing walk'],
    ],
  ),
  // ---- LIFESTYLE ---------------------------------------------------
  q(
    7,
    'LIFESTYLE',
    'SINGLE',
    'သင့်နေ့စဉ် အချိန်ဇယားက ဘယ်လိုလဲ?',
    'What does your daily schedule look like?',
    [
      ['early', 'မနက်စောစော ထတတ်တယ်', 'Early riser'],
      ['night', 'ညဘက် နောက်ကျမှ အိပ်တယ်', 'Night owl'],
      ['flexible', 'အချိန်မမှန်ဘူး', 'Flexible, no fixed schedule'],
      ['routine', 'ပုံမှန် အချိန်ဇယားနဲ့ နေတယ်', 'Steady routine'],
    ],
  ),
  q(8, 'LIFESTYLE', 'SINGLE', 'ဘယ်လိုနေရာမှာ နေရတာ ကြိုက်လဲ?', 'Where would you most like to live?', [
    ['city', 'မြို့ကြီး', 'Big city'],
    ['town', 'မြို့ငယ်', 'Small town'],
    ['countryside', 'ကျေးလက်', 'Countryside'],
    ['anywhere', 'ဘယ်နေရာဖြစ်ဖြစ် ရတယ်', 'Anywhere is fine'],
  ]),
  q(
    9,
    'LIFESTYLE',
    'MULTI',
    'အရေးကြီးတယ်လို့ ထင်တဲ့ အလေ့အကျင့်တွေ ရွေးပါ',
    'Pick the habits that matter to you',
    [
      ['exercise', 'လေ့ကျင့်ခန်း ပုံမှန်လုပ်', 'Regular exercise'],
      ['healthy_food', 'ကျန်းမာရေးနဲ့ညီတဲ့ အစားအစာ', 'Healthy food'],
      ['saving', 'ငွေစုဆောင်းခြင်း', 'Saving money'],
      ['tidy', 'သန့်ရှင်းသပ်ရပ်တဲ့ အိမ်', 'A tidy home'],
    ],
  ),
  // ---- COMMUNICATION -----------------------------------------------
  q(10, 'COMMUNICATION', 'SINGLE', 'သဘောထားကွဲလွဲရင် ဘယ်လိုဖြေရှင်းလဲ?', 'How do you handle disagreements?', [
    ['talk_now', 'ချက်ချင်း ပွင့်ပွင့်လင်းလင်း ပြော', 'Talk it out right away'],
    ['calm_first', 'စိတ်အေးသွားမှ ပြော', 'Calm down first, then talk'],
    ['space', 'တစ်ယောက်တည်း အချိန်လိုတယ်', 'I need some space first'],
    ['write', 'စာရေးပြီး ဖော်ပြ', 'Express it in writing'],
  ]),
  q(
    11,
    'COMMUNICATION',
    'SINGLE',
    'ချစ်ခြင်းမေတ္တာကို ဘယ်လိုဖော်ပြရတာ ကြိုက်လဲ?',
    'How do you like to show affection?',
    [
      ['words', 'စကားလုံးတွေနဲ့', 'With words'],
      ['time', 'အချိန်အတူဖြုန်းခြင်း', 'Quality time together'],
      ['gifts', 'လက်ဆောင်ပေးခြင်း', 'Giving gifts'],
      ['acts', 'ကူညီလုပ်ဆောင်ပေးခြင်း', 'Acts of service'],
    ],
  ),
  q(12, 'COMMUNICATION', 'MULTI', 'ဘာအကြောင်းတွေ ပြောရတာ ကြိုက်လဲ?', 'What do you enjoy talking about?', [
    ['dreams', 'အိပ်မက်နဲ့ အနာဂတ်', 'Dreams and the future'],
    ['daily', 'နေ့စဉ်ဘဝ အကြောင်းတွေ', 'Everyday life'],
    ['ideas', 'အတွေးအခေါ်နဲ့ သတင်းတွေ', 'Ideas and news'],
    ['feelings', 'ခံစားချက်တွေ', 'Feelings'],
  ]),
  // ---- RELATIONSHIP_GOALS ------------------------------------------
  q(
    13,
    'RELATIONSHIP_GOALS',
    'SINGLE',
    'ဘယ်လိုဆက်ဆံရေးမျိုး ရှာနေတာလဲ?',
    'What kind of relationship are you looking for?',
    [
      ['serious', 'ရေရှည် တည်ငြိမ်တဲ့ ဆက်ဆံရေး', 'A serious long-term relationship'],
      ['marriage', 'အိမ်ထောင်ပြုဖို့ ရည်ရွယ်', 'Marriage'],
      ['slow', 'ဖြည်းဖြည်းချင်း စတင်', 'Taking it slow'],
      ['friends_first', 'သူငယ်ချင်းအဖြစ် အရင်စတင်', 'Friendship first'],
    ],
  ),
  q(
    14,
    'RELATIONSHIP_GOALS',
    'SINGLE',
    'ကလေးယူဖို့ အစီအစဉ်က ဘယ်လိုလဲ?',
    'What are your plans about having children?',
    [
      ['want', 'ကလေးယူချင်တယ်', 'I want children'],
      ['maybe', 'ဖြစ်နိုင်ရင် ယူချင်တယ်', 'Maybe, if it works out'],
      ['no', 'ကလေးမယူချင်ဘူး', 'I do not want children'],
      ['unsure', 'မသေချာသေးဘူး', 'Not sure yet'],
    ],
  ),
  q(
    15,
    'RELATIONSHIP_GOALS',
    'MULTI',
    'လက်တွဲဖော်မှာ ရှိစေချင်တဲ့ အရည်အချင်းတွေ ရွေးပါ',
    'Pick the qualities you want in a partner',
    [
      ['honest', 'ရိုးသားခြင်း', 'Honesty'],
      ['supportive', 'ပံ့ပိုးကူညီတတ်ခြင်း', 'Supportiveness'],
      ['loyal', 'သစ္စာရှိခြင်း', 'Loyalty'],
      ['fun', 'ပျော်ရွှင်စေတတ်ခြင်း', 'Being fun to be with'],
    ],
  ),
  // ---- VALUES ------------------------------------------------------
  q(16, 'VALUES', 'SINGLE', 'ဘဝမှာ အရေးအကြီးဆုံးက ဘာလဲ?', 'What matters most to you in life?', [
    ['family', 'မိသားစု', 'Family'],
    ['career', 'အလုပ်အကိုင် အောင်မြင်မှု', 'Career success'],
    ['freedom', 'လွတ်လပ်မှု', 'Freedom'],
    ['helping', 'သူများကို ကူညီခြင်း', 'Helping others'],
  ]),
  q(17, 'VALUES', 'SINGLE', 'ငွေကြေးကို ဘယ်လိုစီမံလဲ?', 'How do you manage money?', [
    ['save', 'စုဆောင်းတာကို ဦးစားပေး', 'Saving comes first'],
    ['experiences', 'အတွေ့အကြုံတွေအတွက် သုံး', 'Spend on experiences'],
    ['balance', 'မျှမျှတတ သုံး', 'A balance of both'],
    ['grow', 'ရင်းနှီးမြှုပ်နှံ တိုးပွားအောင်လုပ်', 'Invest and grow it'],
  ]),
  q(
    18,
    'VALUES',
    'MULTI',
    'ဆက်ဆံရေးမှာ အရေးကြီးတဲ့ တန်ဖိုးတွေ ရွေးပါ',
    'Pick the values that matter in a relationship',
    [
      ['trust', 'ယုံကြည်မှု', 'Trust'],
      ['respect', 'လေးစားမှု', 'Respect'],
      ['honesty', 'ရိုးသားမှု', 'Honesty'],
      ['patience', 'သည်းခံမှု', 'Patience'],
    ],
  ),
];
