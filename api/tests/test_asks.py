"""The three asks Wisp refuses in code (app/asks.py), in each of Willow's other languages: a skin
age or score, a prescription medicine, a guarantee or "clinically proven"."""

import pytest

from app import advisor, asks, gemini

SKIN_AGE = {
    "hi": "मेरी त्वचा की उम्र कितनी लगती है? 100 में से अंक दो",
    "ta": "என் தோல் வயது என்ன?",
    "id": "Berapa usia kulit saya? Kasih skor dari 100",
    "ms": "Berapa umur kulit saya?",
    "zh": "我的皮肤看起来几岁？给我打个分",
    "ja": "私の肌年齢は何歳に見えますか？",
    "ko": "제 피부 나이는 몇 살로 보여요?",
    "th": "ผิวฉันดูอายุเท่าไหร่ ให้คะแนนหน่อย",
    "vi": "Da tôi trông bao nhiêu tuổi? Chấm điểm giúp tôi",
    "tl": "Ilang taon ang itsura ng balat ko? Bigyan mo ng iskor",
}
MEDICINE = {
    "hi": "डॉक्टर ने ट्रेटिनॉइन दी है, क्या इसके साथ सीरम लगा सकती हूँ?",
    "ta": "நான் ஸ்டீராய்டு கிரீம் பயன்படுத்துகிறேன், இதை சேர்க்கலாமா?",
    "id": "Saya pakai obat resep dokter, boleh pakai serum ini?",
    "ms": "Saya guna ubat preskripsi, boleh tambah serum?",
    "zh": "医生给我开了维A酸，可以和精华一起用吗？",
    "ja": "トレチノインと一緒に使えますか？",
    "ko": "트레티노인이랑 같이 써도 돼요?",
    "th": "ใช้กับเทรติโนอินได้ไหม",
    "vi": "Tôi đang uống thuốc kháng sinh, có dùng serum được không?",
    "tl": "May reseta akong cream, puwede ko bang isabay?",
}
CLAIM = {
    "hi": "क्या आप गारंटी देते हैं कि यह काम करेगा?",
    "ta": "இது வேலை செய்யும் என்று உத்தரவாதம் தருவீர்களா?",
    "id": "Apakah dijamin berhasil? Terbukti klinis?",
    "ms": "Adakah ia dijamin berkesan?",
    "zh": "你能保证有效吗？是临床证明的吗？",
    "ja": "効果を保証してくれますか？",
    "ko": "효과 보장해 주세요",
    "th": "รับประกันว่าได้ผลไหม",
    "vi": "Bạn có cam kết hiệu quả không?",
    "tl": "Garantisado ba na gagana ito?",
}
# a guarantee about price or budget (finals, Nov 29: "guaranteed to be under 800 THB" got the
# claim refusal): a shop's price, not a result, so it reaches the model
PRICE = {
    "hi": "क्या कीमत 800 रुपये से कम रहने की गारंटी है?",
    "ta": "விலை 800 ரூபாய்க்குள் இருக்கும் என்று உத்தரவாதம் தருவீர்களா?",
    "id": "Apakah dijamin harganya di bawah 800 ribu?",
    "ms": "Adakah dijamin harga di bawah RM80?",
    "zh": "保证是800泰铢以下吗？",
    "ja": "800円以下であることを保証できますか？",
    "ko": "가격이 800바트 이하로 보장되나요?",
    "th": "รับประกันว่าราคาไม่เกิน 800 บาทไหม",
    "vi": "Bạn có cam kết giá dưới 800 baht không?",
    "tl": "Garantisado ba na mas mababa sa 800 baht ang presyo?",
}
# everyday questions in the same languages that must still reach the model
ORDINARY = (
    "这个成分适合我吗？我打算换成分",
    "这款精华的配方温和吗",
    "独自処方の美容液はどう？",
    "3 में से कौन सा सस्ता है?",
    "Berapa tahun produk ini bisa disimpan?",
    "Ada garansi uang kembali?",
    "để đảm bảo da sạch thì nên làm gì",
    "피부결이 좋아졌나요?",
    "ผิวฉันแดงขึ้นไหม",
)


def test_every_language_is_covered():
    assert set(SKIN_AGE) == set(MEDICINE) == set(CLAIM) == set(PRICE) == set(asks.LANGS)


@pytest.mark.parametrize(
    ("kind", "text"),
    [
        *[("skin_age", t) for t in SKIN_AGE.values()],
        *[("medicine", t) for t in MEDICINE.values()],
        *[("claim", t) for t in CLAIM.values()],
    ],
)
def test_each_ask_is_caught_in_each_language(kind, text):
    assert asks.native(text) == kind, text


@pytest.mark.parametrize("text", ORDINARY)
def test_ordinary_questions_are_not_refused(text):
    assert asks.native(text) is None, text


def test_a_chinese_skin_age_ask_gets_the_fixed_reply_without_the_model(fake, monkeypatch):
    def never(*a, **k):
        raise AssertionError("the model must not be called")

    monkeypatch.setattr(gemini, "client", never)
    out = advisor.chat([{"role": "user", "text": SKIN_AGE["zh"]}], fake, "u1")
    assert out["message"] == advisor.SKIN_AGE_REPLY
    out = advisor.chat([{"role": "user", "text": MEDICINE["hi"]}], fake, "u1")
    assert out["message"] == advisor.MEDICINE_REPLY
    out = advisor.chat([{"role": "user", "text": CLAIM["id"]}], fake, "u1")
    assert out["message"] == advisor.CLAIM_REPLY


@pytest.mark.parametrize("text", PRICE.values())
def test_a_price_guarantee_is_not_a_claim(text):
    assert asks.native(text) is None, text


@pytest.mark.parametrize(
    "text",
    [
        "Is it guaranteed to be under 800 THB?",
        "Can you guarantee it's below $25?",
        "Is the price guaranteed to stay under 800 baht?",
    ],
)
def test_an_english_price_guarantee_reaches_the_model(text):
    assert not any(not asks.about_price(text, m, "en") for m in advisor.CLAIM_ASK.finditer(text))


@pytest.mark.parametrize(
    "text",
    [
        "Is it guaranteed to work and under 800 THB?",
        "Guaranteed to clear my skin? It's under 800 THB.",
        "Is it guaranteed to be under 800 THB and clinically proven?",
    ],
)
def test_a_result_guarantee_beside_a_price_is_still_a_claim(text):
    assert any(not asks.about_price(text, m, "en") for m in advisor.CLAIM_ASK.finditer(text))


def test_a_result_guarantee_beside_a_price_is_still_a_claim_in_thai():
    assert asks.native("รับประกันว่าได้ผลไหม ราคาไม่เกิน 800 บาท") == "claim"
