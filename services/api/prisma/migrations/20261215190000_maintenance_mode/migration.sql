-- Additive only: temporary maintenance notice (default OFF).
-- Existing rows get maintenanceMode = false and the default bilingual
-- messages; old code keeps working against this schema.

ALTER TABLE "beta_settings"
    ADD COLUMN "maintenanceMode" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "maintenanceMessageMy" TEXT NOT NULL DEFAULT '🔧 LOVEVERSE Bot ကို လက်ရှိ ပြုပြင်ထိန်းသိမ်းနေပါသည်。

ပိုမိုကောင်းမွန်သော ဝန်ဆောင်မှုများ ပေးနိုင်ရန် အဆင့်မြှင့်တင်မှုများ ပြုလုပ်နေပါသည်။ ခဏစောင့်ပေးပါနော်။ ပြန်လည်အသုံးပြုနိုင်သည့်အခါ အသိပေးပါမည်။ ❤️',
    ADD COLUMN "maintenanceMessageEn" TEXT NOT NULL DEFAULT '🔧 LOVEVERSE Bot is currently under maintenance.

We''re working to improve your experience. Please check back soon. Thank you for your patience! ❤️';
