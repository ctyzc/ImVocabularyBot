// Автозаполнение карточки из бесплатных словарей (без ключей):
//  • dictionaryapi.dev — определение, пример, транскрипция, аудио
//  • MyMemory — подсказка русского перевода (лимит ~5000 символов в день, нам хватает)

export async function lookup(word) {
  const w = word.trim();
  const [en, ru] = await Promise.allSettled([english(w), russian(w)]);
  return { ...(en.status === 'fulfilled' ? en.value : {}), ru: ru.status === 'fulfilled' ? ru.value : '' };
}

async function english(word) {
  const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
  if (!res.ok) return {};
  const entries = await res.json();
  const phon = entries.flatMap((e) => e.phonetics || []);
  const audio = phon.find((p) => p.audio && /-uk\.mp3$/.test(p.audio))?.audio || phon.find((p) => p.audio)?.audio || '';
  const ipa = entries.find((e) => e.phonetic)?.phonetic || phon.find((p) => p.text)?.text || '';
  const meanings = entries.flatMap((e) => e.meanings || []);
  // Предпочитаем значение, у которого есть пример
  let best = null;
  for (const m of meanings) {
    for (const d of m.definitions || []) {
      if (!best) best = { pos: m.partOfSpeech, d };
      if (d.example) { best = { pos: m.partOfSpeech, d }; break; }
    }
    if (best?.d.example) break;
  }
  const synonyms = [...new Set(meanings.flatMap((m) => [...(m.synonyms || []), ...(m.definitions || []).flatMap((d) => d.synonyms || [])]))].slice(0, 4);
  return {
    ipa,
    audio_url: audio.startsWith('//') ? 'https:' + audio : audio,
    definition_en: best ? `(${best.pos}) ${best.d.definition}` + (synonyms.length ? ` Syn: ${synonyms.join(', ')}` : '') : '',
    example: best?.d.example || '',
  };
}

async function russian(word) {
  const res = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=en|ru`);
  if (!res.ok) return '';
  const data = await res.json();
  const main = data?.responseData?.translatedText || '';
  const alts = (data?.matches || [])
    .filter((m) => m.translation && m.quality >= 50)
    .map((m) => m.translation.toLowerCase().replace(/[.!]$/, ''));
  const all = [...new Set([main.toLowerCase(), ...alts].map((t) => t.replace(/\s+,/g, ',').trim()))].filter((t) => t && t !== word.toLowerCase() && !/[a-z]/i.test(t));
  return all.slice(0, 3).join(', ');
}

/** Озвучка: аудио из словаря, иначе системный синтез речи (британский английский). */
export function speak(word, audioUrl) {
  if (audioUrl) {
    const a = new Audio(audioUrl);
    a.play().catch(() => tts(word));
    return;
  }
  tts(word);
}

function tts(word) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(word);
  u.lang = 'en-GB';
  const voice = speechSynthesis.getVoices().find((v) => v.lang === 'en-GB') || speechSynthesis.getVoices().find((v) => v.lang.startsWith('en'));
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
