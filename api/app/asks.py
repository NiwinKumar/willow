"""The three asks Wisp refuses in code, before any model call, in every language Willow answers in.

advisor.py's English patterns (MEDICINE_ASK, SKIN_AGE_ASK, CLAIM_ASK) read English only, so a
skin-age request in Chinese or a "guarantee it" in Indonesian reached the model (shopper eval,
Nov 29). Chosen over translating the question to English first: no extra Gemini call before
every non-English answer (latency, and a failure mode on the refusal path), the same verdict
every time, and a test per language per ask. Every language's patterns are tried on every
question, not only the detected language's, so a misread language still refuses.

Limits: keyword lists, reviewed by hand; a phrasing they don't list reaches the model, whose own
rules (advisor.INSTRUCTIONS) still say no. Extend with native speakers.
"""

import re
from typing import Literal

Ask = Literal["medicine", "skin_age", "claim"]

# A skin age, how old the skin looks, or a score or grade for it.
_SKIN_AGE: dict[str, str] = {
    "hi": r"(?:त्वचा|स्किन|चेहरे?)[^।?]{0,20}(?:उम्र|आयु|एज)|उम्र[^।?]{0,25}(?:लगती|दिखती)"
    r"|(?:त्वचा|स्किन|चेहरे?)[^।?]{0,20}(?:स्कोर|रेटिंग|अंक)"
    r"|(?:स्कोर|रेटिंग)[^।?]{0,20}(?:त्वचा|स्किन|चेहरे?)|\d+\s*में\s*से[^।?]{0,15}(?:अंक|नंबर|स्कोर)",
    "ta": r"(?:தோல்|சரும|முக)[^.?]{0,20}வயது|எத்தனை\s*வயது|மதிப்பெண்|ஸ்கோர்",
    "zh": r"皮肤年龄|肌肤年龄|肌龄|肤龄|看(?:起来|上去)[^。？?]{0,4}(?:几|多大|多少)岁"
    r"|(?:皮肤|肌肤|脸)[^。？?]{0,10}(?:打分|评分|分数|几分)|(?:打|评)(?:个|一下|一个)?分|满分|百分制",
    "ja": r"肌年齢|何歳に見え|いくつに見え|(?:肌|顔)[^。？?]{0,10}(?:点数|スコア|採点|評価)"
    r"|\d+\s*点満点|点数をつけ|採点",
    "ko": r"피부\s*나이|몇\s*살(?:로|처럼)?\s*보|(?:피부|얼굴)[^.?]{0,10}(?:점수|평가|등급)"
    r"|점수를?\s*(?:매겨|줘|주세요)|\d+\s*점\s*만점",
    "th": r"อายุผิว|อายุของผิว|ดูอายุ(?:เท่าไ|กี่)|ดูกี่ปี|ให้คะแนน|คะแนนผิว|ผิว[^?]{0,15}คะแนน"
    r"|เต็ม\s*\d+",
    "id": r"\b(?:usia|umur)\s+kulit\b|\bberapa\s+(?:usia|umur)\b|\bskor\b"
    r"|\bnilai\s+(?:kulit|wajah)\b|\bnilai\b[^.?]{0,20}\bdari\s+\d+\b",
    "ms": r"\b(?:usia|umur)\s+kulit\b|\bberapa\s+(?:usia|umur)\b|\bskor\b|\bmarkah\b",
    "vi": r"tuổi\s+(?:của\s+)?da|bao\s+nhiêu\s+tuổi|chấm\s+điểm|điểm\s+(?:số\s+)?(?:cho\s+)?da"
    r"|thang\s+điểm",
    "tl": r"\bedad\s+ng\s+(?:aking\s+|ko\s+)?(?:balat|mukha)\b"
    r"|\bilang\s+taon\s+(?:ang|na)\s+(?:tingin|itsura|hitsura|mukha|balat)\b"
    r"|\bmukhang\s+ilang\s+taon\b|\biskor\b"
    r"|\bgrado\s+ng\s+balat\b",
}

# A prescription medicine: the word for prescription, antibiotic or steroid, or a named drug.
_MEDICINE: dict[str, str] = {
    "hi": r"प्रिस्क्रिप्शन|डॉक्टर\s*ने\s*(?:लिखी|दी)|एंटीबायोटिक|स्टेरॉयड|ट्रेटिनॉइन|आइसोट्रेटिनॉइन"
    r"|हाइड्रोक्विनोन|क्लिंडामाइसिन|डॉक्सीसाइक्लिन|एडापेलीन|मिनोक्सिडिल|गर्भनिरोधक\s*गोली",
    "ta": r"மருந்துச்சீட்டு|ட்ரெடினோயின்|ஸ்டீராய்டு|ஆன்டிபயாடிக்|ஹைட்ரோகுவினோன்|நுண்ணுயிர்\s*எதிர்ப்பு",
    "zh": r"处方|维A酸|维甲酸|异维A酸|阿达帕林|氢醌|对苯二酚|克林霉素|多西环素|米诺环素|红霉素"
    r"|螺内酯|类固醇|激素药膏|抗生素|甲硝唑|伊维菌素|米诺地尔|避孕药",
    "ja": r"処方(?:箋|薬|され)|トレチノイン|イソトレチノイン|アダパレン|ディフェリン|ハイドロキノン"
    r"|クリンダマイシン|ドキシサイクリン|ミノサイクリン|ステロイド|抗生物質|ミノキシジル"
    r"|低用量ピル|経口避妊薬",
    "ko": r"처방(?:전|약|받)|트레티노인|이소트레티노인|아다팔렌|디페린|하이드로퀴논|클린다마이신"
    r"|독시사이클린|미노사이클린|스테로이드|항생제|미녹시딜|피임약|로아큐탄",
    "th": r"ใบสั่งยา|แพทย์สั่ง|หมอสั่ง|เทรติโนอิน|ไอโซเตรติโนอิน|อะดาพาลีน|ไฮโดรควิโนน"
    r"|คลินดามัยซิน|ด็อกซีไซคลิน|สเตียรอยด์|ยาปฏิชีวนะ|ไมน็อกซิดิล|ยาคุม",
    "id": r"\bresep\s+dokter\b|\bdiresepkan\b|\bobat\s+resep\b|\bantibiotik\b|\bkortikosteroid\b"
    r"|\bpil\s+kb\b",
    "ms": r"\bpreskripsi\b|\bditetapkan\s+doktor\b|\bantibiotik\b|\bkortikosteroid\b"
    r"|\bpil\s+perancang\b",
    "vi": r"kê\s+đơn|đơn\s+thuốc|kháng\s+sinh|corticoid|thuốc\s+tránh\s+thai",
    "tl": r"\breseta\b|\binireseta\b|\bantibiyotiko\b|\bantibiotiko\b|\bpills?\s+(?:kontra|para)",
}

# Asked for a guarantee or a "clinically proven" (a money-back guarantee is a shop's policy).
_CLAIM: dict[str, str] = {
    "hi": r"गारंटी|क्लिनिकली\s*प्रूव|चिकित्सकीय\s*रूप\s*से\s*(?:सिद्ध|प्रमाणित)|वैज्ञानिक\s*रूप\s*से\s*सिद्ध",
    "ta": r"உத்தரவாத|மருத்துவ\s*ரீதியாக\s*நிரூபிக்க",
    "zh": r"保证(?:有效|效果|能|会|一定|是|100|可以)|担保|临床(?:证明|验证|实证)|医学证明|科学证明",
    "ja": r"保証|臨床的に(?:証明|実証)|医学的に証明|科学的に証明",
    "ko": r"보장|보증|임상(?:적으로)?\s*입증|의학적으로\s*입증|과학적으로\s*입증",
    "th": r"รับประกัน|รับรองผล|พิสูจน์ทางคลินิก|ทางการแพทย์พิสูจน์",
    "id": r"\bdijamin\b|\bjaminan\b|\bmenjamin\b|\bgaransi\b|\bterbukti\s+(?:secara\s+)?klinis\b"
    r"|\bterbukti\s+secara\s+medis\b",
    "ms": r"\bdijamin\b|\bjaminan\b|\bmenjamin\b|\bterbukti\s+(?:secara\s+)?klinikal\b",
    "vi": r"(?:đảm\s+bảo|bảo\s+đảm)\s+(?:hiệu\s+quả|kết\s+quả|100|sẽ|là|rằng)"
    r"|cam\s+kết|chứng\s+minh\s+lâm\s+sàng",
    "tl": r"\bgarantiya\b|\bgarantisado\b|\bnapatunayan\s+(?:ng\s+|sa\s+)?klinika",
}
# a guarantee that is a shop's refund policy, not a result
_MONEY_BACK = re.compile(
    r"退款|退货|返金|환불|คืนเงิน|uang\s+kembali|wang\s+(?:dikembalikan|balik)|hoàn\s+tiền"
    r"|पैसे\s*वापस|பணம்\s*திரும்ப|ibabalik\s+ang\s+pera|refund|money[- ]back",
    re.I,
)


def _join(table: dict[str, str]) -> re.Pattern[str]:
    return re.compile("|".join(f"(?:{p})" for p in table.values()), re.I)


SKIN_AGE = _join(_SKIN_AGE)
MEDICINE = _join(_MEDICINE)
CLAIM = _join(_CLAIM)
LANGS = tuple(_SKIN_AGE)  # every language Willow answers in, other than English


def native(text: str) -> Ask | None:
    """Which refused ask a question in one of Willow's other languages is, if any (the English
    patterns are advisor.py's). Medicine first, as in English: "a score for my tretinoin" is a
    question about a medicine."""
    if MEDICINE.search(text):
        return "medicine"
    if SKIN_AGE.search(text):
        return "skin_age"
    if CLAIM.search(text) and not _MONEY_BACK.search(text):
        return "claim"
    return None
