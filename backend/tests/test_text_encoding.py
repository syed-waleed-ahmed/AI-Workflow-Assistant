"""The code page of a file that does not name it. `test_file_validation.py` covers whole uploads."""

from __future__ import annotations

import pytest

from app.utils.text_encoding import decode_text


def table(names: list[str], encoding: str) -> bytes:
    return ("name;revenue\n" + "".join(f"{name};{i}\n" for i, name in enumerate(names))).encode(encoding)


@pytest.mark.parametrize(
    ("encoding", "names"),
    [
        # Two rows are enough where a letter only occurs in some places.
        ("cp1252", ["Año", "Muñoz"]),
        ("cp1250", ["Toruń", "Gdańsk"]),
        ("cp1252", ["Città", "Tè verde"]),
        ("cp1250", ["Plzeň", "Čaj"]),
        ("cp1252", ["Hafnarfjörður", "Ísafjörður", "Þórshöfn"]),
        ("cp1254", ["Muğla", "Şehir", "Ağrı"]),
        ("cp1257", ["Mėnuo", "Gegužė", "Šiauliai", "Klaipėda"]),
        # Signs next to words and numbers are not letters of another code page.
        ("cp1252", ["5 m³", "cm³", "10 µm", "½ price", "£5m", "£4bn", "±3 %", "1º", "Nº 5"]),
        ("cp1252", ["It’s “new”", "3 – 5", "Col·lecció", "€ 9.99", "25 °C", "Acme™"]),
        ("cp1250", ["Łukasz", "Michał", "Wrocław", "Żywiec"]),
        # Customers from everywhere fit no single language.
        ("cp1252", ["Ordóñez", "Guimarães", "Größe GmbH", "Smörgåsbord", "Søndag A/S", "Sœur SARL", "Pão"]),
        ("cp1251", ["Київ", "Їжак", "Кількість", "МОСКВА", "Санкт-Петербург"]),
        ("cp1253", ["Ποσότητα", "Μήνας", "ΑΘΗΝΑ", "Και"]),
    ],
)
def test_the_code_page_is_the_one_whose_words_are_possible(encoding, names):
    content = table(names, encoding)
    assert decode_text(content) == (content.decode(encoding), encoding)


@pytest.mark.parametrize(
    ("encoding", "found", "names"),
    [
        ("shift_jis", "cp932", ["東京", "大阪", "売上", "りんご", "コーヒー", "合計", "顧客", "牛乳"]),
        ("gb18030", "gb18030", ["北京", "上海", "广州", "销售额", "苹果", "合计", "数量", "有限公司"]),
        ("euc_kr", "cp949", ["서울", "부산", "대구", "매출", "사과", "합계", "수량", "날짜"]),
    ],
)
def test_other_writing_systems_are_left_to_the_statistics(encoding, found, names):
    content = table(names * 5, encoding)
    assert decode_text(content) == (content.decode(encoding), found)


def test_utf_8_is_tried_first():
    assert decode_text("España;Łódź\n".encode()) == ("España;Łódź\n", "utf-8")
    assert decode_text(b"\xef\xbb\xbfname\n") == ("name\n", "utf-8")


def test_bytes_that_no_code_page_has_are_still_read():
    text, _ = decode_text(b"name;revenue\nMu\xf1oz\x81\x8d\x9d;1\n")
    assert text.startswith("name;revenue\n") and text.endswith(";1\n")


def test_a_very_long_word_is_read_quickly():
    """Searching it again from each of its letters would take minutes."""
    content = b"note\n" + b"x" * 1_000_000 + b"\nMu\xf1oz\n"
    assert decode_text(content)[0].endswith("\nMuñoz\n")
