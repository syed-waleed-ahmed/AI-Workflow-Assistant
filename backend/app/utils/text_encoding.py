"""The encoding of a text file that does not say what it is.

Excel saves "CSV (Comma delimited)" in the code page of the computer. The Windows code pages differ
in a handful of letters, so a table with a few names gives statistics nothing to work with, and
"España" became "Espańa". Spelling does settle it: no language writes "ń" before a vowel, and none
has a "³" inside a word. Each code page is therefore judged by how many words it turns into words
that one of its languages could have.
"""

from __future__ import annotations

import re
from collections.abc import Callable

from charset_normalizer import from_bytes

# Two for each word of the text that cannot be right, one if only another language could have it.
_Judge = Callable[[str], int]

_CONSONANT = "[b-df-hj-np-tv-xz]"
# The letters outside a-z of each language, with a look at the neighbours where a letter only
# occurs in some places.
_WESTERN = (
    r"[äöüßé]",  # German
    r"[áéíóúü]|ñ(?=[aeiouáéíóú])",  # Spanish
    r"[áâàéêíóôúü]|ã(?=[oeis]|$)|õ(?=e)|ç(?=[aouáâãóõú])",  # Portuguese
    r"[àèéìíîòóùú]$",  # Italian
    rf"[éâêëîïôûüÿœ]|(?<=\w)è(?={_CONSONANT})|à$|(?<=o)ù$|ç(?=[aouâô])",  # French
    r"[åäöéü]",  # Swedish, Finnish
    r"[øåéöô]|(?<!i)æ",  # Danish, Norwegian
    rf"[éêëïöüçáóíú]|è(?={_CONSONANT})",  # Dutch
    rf"[àéíïóúü]|(?<=\w)[èò](?={_CONSONANT}|$)|ç(?=[aouàóú]|$)",  # Catalan
)
_CENTRAL = (
    r"[ąćęłóśźż]|ń(?![aeiouyąęó])",  # Polish
    r"[áčďéěíňóřšťúůýž]",  # Czech
    r"[áäčďéíĺľňóôŕšťúýž]",  # Slovak
    r"[áéíóöőúüű]",  # Hungarian
    r"[ăâîşţ]",  # Romanian
    r"[čćđšž]",  # Croatian, Slovenian
    r"[äöüß]",  # German
)
_TURKISH = (r"[çğıöşüâîû]",)
_BALTIC = (r"[ąčęėįšųūž]", r"[āčēģīķļņšūž]", r"[äõöüšž]")  # Lithuanian, Latvian, Estonian
_ICELANDIC = (r"[áðéíóúýþæö]",)

# Letters of any alphabet. Python also counts "²", "½" and "º" as such.
_LETTER = r"[^\W\d_¹²³¼½¾ªºµ]"
_WORD = re.compile(f"{_LETTER}+")
# A sign that touches a word like this is a letter of another code page: "Wroc³aw", "£ukasz". "m³"
# and "£5m" are what they look like. An accent on its own is always a misread sign, such as "²".
_STRAY = re.compile(
    rf"(?<={_LETTER})[¹£¤¥¢¦¬±¼½¾¿¡¯¨´¸§¶]|(?<={_LETTER})[²³](?={_LETTER})|(?<={_LETTER}{{3}})[²³]"
    rf"|[¹²³¼½¾¤¦¬¯¨´¸](?={_LETTER})|(?<!\d)[ªº](?={_LETTER})|£(?={_LETTER}{{4}})|[ˇ˘˛˝˙]"
)
# The look back keeps a very long word from being searched again from each of its letters.
_FOREIGN_BYTES = re.compile(rb"(?<![A-Za-z\x80-\xff])[A-Za-z]*[\x80-\xff][A-Za-z\x80-\xff]*")
MAX_WORDS = 5000


def _foreign_words(text: str) -> list[str]:
    return [word for word in _WORD.findall(text) if not word.isascii()]


def _latin(languages: tuple[str, ...]) -> _Judge:
    spelled = [re.compile(rf"(?:[a-z]|{letters})+") for letters in languages]

    def misfits(text: str) -> int:
        words = [word.replace("İ", "i").lower() for word in _foreign_words(text)]
        # A longer word without any letter from a-z belongs to another alphabet.
        latin = [word for word in words if len(word) == 1 or re.search("[a-z]", word)]
        wrong = len(_STRAY.findall(text)) + len(words) - len(latin)
        fits = [[spelling.fullmatch(word) is not None for word in latin] for spelling in spelled]
        # Most files are in one language. A list of customers from everywhere still has to win
        # against a code page that fits none of its names.
        in_one_language = min(row.count(False) for row in fits)
        in_any_language = sum(not any(word) for word in zip(*fits, strict=True))
        return 2 * wrong + in_one_language + in_any_language

    return misfits


def _alphabet(letters: str, accents: str = "") -> _Judge:
    """An alphabet of its own: the whole word is written in it, with capitals only where they belong.

    Greek words of more than one syllable carry one of the `accents`.
    """
    spelled = re.compile(f"[{letters}{accents}]+")

    def possible(word: str) -> bool:
        lower = word.lower()
        if not spelled.fullmatch(lower) or not (word.isupper() or word[1:] == lower[1:]):
            return False
        return not accents or word.isupper() or len(word) < 4 or any(letter in accents for letter in lower)

    def misfits(text: str) -> int:
        return 2 * (len(_STRAY.findall(text)) + sum(not possible(word) for word in _foreign_words(text)))

    return misfits


# In the order that settles a tie: Western European files are by far the most common ones.
# Icelandic comes late, because its three letters of its own are the Turkish ones in cp1254.
# The number is the count per word that is too much. A list of names from everywhere is only partly
# in one language, but Chinese or Korean bytes give Greek and Cyrillic words now and then.
_CODE_PAGES: tuple[tuple[str, _Judge, float], ...] = (
    ("cp1252", _latin(_WESTERN), 1),
    ("cp1250", _latin(_CENTRAL), 1),
    ("cp1254", _latin(_TURKISH), 1),
    ("cp1257", _latin(_BALTIC), 1),
    ("cp1251", _alphabet("а-яёђѓєѕіїјљњћќўџґ"), 0.3),
    ("cp1253", _alphabet("α-ω", accents="άέήίόύώϊϋΐ"), 0.3),
    ("cp1252", _latin(_ICELANDIC), 1),
)


def _windows_code_page(content: bytes) -> str | None:
    """The code page that gives the fewest impossible words, or None if all of them give too many."""
    words: dict[bytes, None] = {}
    for match in _FOREIGN_BYTES.finditer(content):
        words[match.group()] = None
        if len(words) == MAX_WORDS:
            break
    sample = b"\n".join(words)
    best, fewest = None, 2 * len(words) + 1
    for name, misfits, too_many in _CODE_PAGES:
        try:
            count = misfits(sample.decode(name))
        except UnicodeDecodeError:
            continue
        if count < min(fewest, too_many * len(words)):
            best, fewest = name, count
    return best


def decode_text(content: bytes) -> tuple[str, str]:
    """The text and the name of its encoding: UTF-8, then a Windows code page, then a statistical guess."""
    try:
        return content.decode("utf-8-sig"), "utf-8"
    except UnicodeDecodeError:
        pass
    encoding = _windows_code_page(content)
    if encoding is None:
        guess = from_bytes(content[:200_000]).best()
        encoding = guess.encoding if guess else "cp1252"
    try:
        return content.decode(encoding), encoding
    except (UnicodeDecodeError, LookupError):
        return content.decode("latin-1"), "latin-1"
