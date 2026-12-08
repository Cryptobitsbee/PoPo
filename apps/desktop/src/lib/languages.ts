/**
 * Languages Gemini 3.5 Transcribe Live accepts as a `languageCodes`
 * hint, with Google's own readiness rating. Shared by Settings (the
 * main language) and the mode editor (a mode's own language).
 *
 * A code is a hint, not a filter: the model still transcribes other
 * languages it hears. Source: the Vertex AI Gemini 3.5 Transcribe page.
 */

export interface LanguageOption {
  value: string;
  label: string;
  description?: string;
}

export const TRANSCRIBE_LANGUAGE_OPTIONS: LanguageOption[] = [
  {
    value: "auto",
    label: "Auto-detect",
    description: "Detects across 85+ languages, switches mid-sentence",
  },

  // ── Supported ──────────────────────────────────────────────
  // Google's own readiness rating for Gemini 3.5 Transcribe. These
  // are the locales it is fully tuned for.
  { value: "en-US", label: "English (US)", description: "Supported" },
  { value: "en-GB", label: "English (UK)", description: "Supported" },
  { value: "en-IN", label: "English (India)", description: "Supported" },
  { value: "en-AU", label: "English (Australia)", description: "Supported" },
  { value: "hi-IN", label: "Hindi", description: "Supported" },
  { value: "es-ES", label: "Spanish (Spain)", description: "Supported" },
  { value: "es-US", label: "Spanish (US)", description: "Supported" },
  { value: "fr-FR", label: "French", description: "Supported" },
  { value: "fr-CA", label: "French (Canada)", description: "Supported" },
  { value: "de-DE", label: "German", description: "Supported" },
  { value: "it-IT", label: "Italian", description: "Supported" },
  { value: "pt-BR", label: "Portuguese (Brazil)", description: "Supported" },
  { value: "pt-PT", label: "Portuguese (Portugal)", description: "Supported" },
  { value: "nl-NL", label: "Dutch", description: "Supported" },
  { value: "pl-PL", label: "Polish", description: "Supported" },
  { value: "ro-RO", label: "Romanian", description: "Supported" },
  { value: "ru-RU", label: "Russian", description: "Supported" },
  { value: "uk-UA", label: "Ukrainian", description: "Supported" },
  { value: "hr-HR", label: "Croatian", description: "Supported" },
  { value: "ca-ES", label: "Catalan", description: "Supported" },
  { value: "da-DK", label: "Danish", description: "Supported" },
  { value: "fi-FI", label: "Finnish", description: "Supported" },
  { value: "sv-SE", label: "Swedish", description: "Supported" },
  { value: "el-GR", label: "Greek", description: "Supported" },
  { value: "tr-TR", label: "Turkish", description: "Supported" },
  { value: "ja-JP", label: "Japanese", description: "Supported" },
  { value: "ko-KR", label: "Korean", description: "Supported" },
  {
    value: "cmn-Hans-CN",
    label: "Mandarin Chinese (Simplified)",
    description: "Supported",
  },
  { value: "vi-VN", label: "Vietnamese", description: "Supported" },

  // ── Experimental ───────────────────────────────────────────
  // Recognised, but Google rates accuracy as experimental. Note that
  // Tamil is absent from this model entirely, so it is not listed.
  { value: "bn-IN", label: "Bengali (India)", description: "Experimental" },
  {
    value: "bn-BD",
    label: "Bengali (Bangladesh)",
    description: "Experimental",
  },
  { value: "te-IN", label: "Telugu", description: "Experimental" },
  { value: "mr-IN", label: "Marathi", description: "Experimental" },
  { value: "gu-IN", label: "Gujarati", description: "Experimental" },
  { value: "kn-IN", label: "Kannada", description: "Experimental" },
  { value: "ml-IN", label: "Malayalam", description: "Experimental" },
  { value: "pa-IN", label: "Punjabi", description: "Experimental" },
  {
    value: "pa-Guru-IN",
    label: "Punjabi (Gurmukhi)",
    description: "Experimental",
  },
  { value: "or-IN", label: "Oriya", description: "Experimental" },
  { value: "as-IN", label: "Assamese", description: "Experimental" },
  { value: "sd-Arab-IN", label: "Sindhi (Arabic)", description: "Experimental" },
  { value: "ne-NP", label: "Nepali", description: "Experimental" },
  { value: "ar-EG", label: "Arabic (Egypt)", description: "Experimental" },
  { value: "fa-IR", label: "Farsi", description: "Experimental" },
  { value: "he-IL", label: "Hebrew", description: "Experimental" },
  { value: "id-ID", label: "Indonesian", description: "Experimental" },
  { value: "jv-ID", label: "Javanese", description: "Experimental" },
  { value: "ms-MY", label: "Malay", description: "Experimental" },
  { value: "fil-PH", label: "Filipino", description: "Experimental" },
  { value: "ceb", label: "Cebuano", description: "Experimental" },
  { value: "th-TH", label: "Thai", description: "Experimental" },
  { value: "km-KH", label: "Khmer", description: "Experimental" },
  { value: "my-MM", label: "Burmese", description: "Experimental" },
  {
    value: "yue-Hant-HK",
    label: "Cantonese (Traditional)",
    description: "Experimental",
  },
  { value: "cs-CZ", label: "Czech", description: "Experimental" },
  { value: "sk-SK", label: "Slovak", description: "Experimental" },
  { value: "sl-SI", label: "Slovenian", description: "Experimental" },
  { value: "hu-HU", label: "Hungarian", description: "Experimental" },
  { value: "bg-BG", label: "Bulgarian", description: "Experimental" },
  {
    value: "rup-BG",
    label: "Bulgarian (Aromanian)",
    description: "Experimental",
  },
  { value: "sr-RS", label: "Serbian", description: "Experimental" },
  { value: "bs-BA", label: "Bosnian", description: "Experimental" },
  { value: "mk-MK", label: "Macedonian", description: "Experimental" },
  { value: "et-EE", label: "Estonian", description: "Experimental" },
  { value: "lv-LV", label: "Latvian", description: "Experimental" },
  { value: "lt-LT", label: "Lithuanian", description: "Experimental" },
  { value: "be-BY", label: "Belarusian", description: "Experimental" },
  { value: "nb-NO", label: "Norwegian", description: "Experimental" },
  { value: "is-IS", label: "Icelandic", description: "Experimental" },
  { value: "gl-ES", label: "Galician", description: "Experimental" },
  {
    value: "es-419",
    label: "Spanish (Latin America)",
    description: "Experimental",
  },
  { value: "mt-MT", label: "Maltese", description: "Experimental" },
  { value: "hy-AM", label: "Armenian", description: "Experimental" },
  { value: "ka-GE", label: "Georgian", description: "Experimental" },
  { value: "az-AZ", label: "Azerbaijani", description: "Experimental" },
  { value: "kk-KZ", label: "Kazakh", description: "Experimental" },
  { value: "ky-KG", label: "Kyrgyz", description: "Experimental" },
  { value: "uz-UZ", label: "Uzbek", description: "Experimental" },
  { value: "tg-TJ", label: "Tajik", description: "Experimental" },
  { value: "mn-MN", label: "Mongolian", description: "Experimental" },
  { value: "af-ZA", label: "Afrikaans", description: "Experimental" },
  { value: "am-ET", label: "Amharic", description: "Experimental" },
  { value: "sw-KE", label: "Swahili (Kenya)", description: "Experimental" },
  { value: "ha-NG", label: "Hausa", description: "Experimental" },
  { value: "ln-CD", label: "Lingala", description: "Experimental" },
  { value: "kea-CV", label: "Kabuverdianu", description: "Experimental" },
];

const KNOWN_CODES = new Set(TRANSCRIBE_LANGUAGE_OPTIONS.map((o) => o.value));

/** True when `code` is "auto" or a code the speech model accepts. */
export function isTranscribeLanguage(code: string | undefined): boolean {
  return !!code && KNOWN_CODES.has(code);
}

/** Display name for a language code, e.g. "te-IN" -> "Telugu". */
export function languageLabel(code: string): string {
  return (
    TRANSCRIBE_LANGUAGE_OPTIONS.find((o) => o.value === code)?.label ?? code
  );
}
