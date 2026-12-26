// SYNTHETIC DATA. Every sentence here was invented for previews and tests.
import { addDays } from '../../src/shared/dates.js';

const CORRECTIONS = [
  ['冠詞', 'I opened issue about the login page.', 'I opened an issue about the login page.', '数えられる単数名詞 issue には冠詞が必要です。初めて話題に出すので an を使います。'],
  ['冠詞', 'Can you check the attached the screenshot?', 'Can you check the attached screenshot?', 'the が重複しています。冠詞は名詞句の先頭に一度だけ置きます。'],
  ['前置詞', 'Let us discuss about the release plan on Monday.', 'Let us discuss the release plan on Monday.', 'discuss は他動詞なので about は不要です。'],
  ['前置詞', 'I am waiting the test result since this morning.', 'I have been waiting for the test result since this morning.', 'wait は for を伴います。since があるので現在完了進行形にします。'],
  ['時制', 'I already send the draft yesterday.', 'I already sent the draft yesterday.', 'yesterday があるので過去形 sent を使います。'],
  ['時制', 'This function return an error when the input is empty.', 'This function returns an error when the input is empty.', '主語 This function は三人称単数なので動詞に s が付きます。'],
  ['語彙', 'Please teach me the reason of this warning.', 'Please tell me the reason for this warning.', '情報を伝えてもらう場合は tell を使います。reason に続く前置詞は for です。'],
  ['語彙', 'I will challenge the new library this week.', 'I will try the new library this week.', '「挑戦する」を challenge と直訳すると不自然です。try が自然です。'],
  ['語順', 'Could you tell me what is the difference?', 'Could you tell me what the difference is?', '間接疑問文では主語 + 動詞の語順になります。'],
  ['単数・複数', 'There are many informations in this document.', 'There is a lot of information in this document.', 'information は不可算名詞です。複数形にせず a lot of を使います。'],
  ['自然な表現', 'I want to know your opinion if you have time.', 'I would love to hear your thoughts when you have a moment.', '丁寧に意見を求める場面では、この言い方のほうが柔らかく響きます。'],
  ['自然な表現', 'My English is not good, so please be patient.', 'I am still working on my English, so thank you for your patience.', '先に感謝を伝えると前向きな印象になります。'],
];

const PHRASES = [
  ['確認', '念のため確認させてください', 'Just to double-check', 'Just to double-check, is the meeting at three?'],
  ['確認', '私の理解が正しければ', 'If I understand correctly', 'If I understand correctly, we only need one table.'],
  ['依頼', 'お手すきの際に', 'When you have a moment', 'When you have a moment, could you review this?'],
  ['依頼', '〜していただけると助かります', 'It would be great if you could', 'It would be great if you could share the file.'],
  ['議論', 'それはもっともですね', 'That makes sense', null],
  ['議論', '別の見方をすると', 'Looking at it another way', 'Looking at it another way, the delay helped us.'],
  ['議論', '要するに', 'In a nutshell', 'In a nutshell, the cache was stale.'],
  ['開発', '原因を切り分ける', 'Narrow down the cause', 'Let us narrow down the cause before changing code.'],
  ['開発', '元に戻す', 'Roll back the change', 'We should roll back the change for now.'],
  ['開発', '不具合を再現する', 'Reproduce the bug', 'I can reproduce the bug on a clean setup.'],
  ['進捗', '順調に進んでいます', 'We are on track', 'We are on track to finish by Friday.'],
  ['進捗', '後ほど改めて連絡します', 'I will get back to you', 'I will get back to you by the end of the day.'],
  ['日常', '話は変わりますが', 'On a different note', 'On a different note, how was your trip?'],
  ['日常', '時と場合によります', 'It depends', null],
  ['日常', '楽しみにしています', 'Looking forward to it', null],
];

export const DEMO_STATUSES = [
  ['demo-phrase-1', 'learned'],
  ['demo-phrase-5', 'learned'],
  ['demo-phrase-11', 'learned'],
  ['demo-phrase-8', 'later'],
];

// Small deterministic generator, so a given end date always yields the same data.
function createRandom(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function createDemoDays(endDate, length = 170) {
  const random = createRandom(20240229);
  const days = [];
  let nextPhrase = 0;

  for (let index = 0; index < length; index += 1) {
    const isLast = index === length - 1;
    const roll = random();
    if (!isLast && roll < 0.24) continue; // a missing day
    const date = addDays(endDate, index - length + 1);

    if (!isLast && roll < 0.29) {
      days.push({
        date,
        wordCount: 0,
        reviewedMessages: 0,
        correctedMessages: 0,
        summary: '英語のメッセージはありませんでした。',
        coverage: 'complete',
        corrections: [],
        phrases: [],
      });
      continue;
    }

    const reviewedMessages = (isLast ? 12 : 4) + Math.floor(random() * 22);
    const count = isLast ? 5 : Math.min(reviewedMessages, Math.floor(random() * 6));
    const start = Math.floor(random() * CORRECTIONS.length);
    const corrections = Array.from({ length: count }, (_, offset) => {
      const [category, original, corrected, reason] = CORRECTIONS[(start + offset) % CORRECTIONS.length];
      return { id: `demo-${date}-${offset + 1}`, original, corrected, reason, category };
    });

    const phrases = [];
    if (nextPhrase < PHRASES.length && (isLast || index % 9 === 0 || random() < 0.05)) {
      const [category, japanese, english, example] = PHRASES[nextPhrase];
      nextPhrase += 1;
      phrases.push({ id: `demo-phrase-${nextPhrase}`, japanese, english, category, ...(example ? { example } : {}) });
    }
    if (isLast) {
      while (nextPhrase < PHRASES.length) {
        const [category, japanese, english, example] = PHRASES[nextPhrase];
        nextPhrase += 1;
        phrases.push({ id: `demo-phrase-${nextPhrase}`, japanese, english, category, ...(example ? { example } : {}) });
      }
    }

    const topics = [...new Set(corrections.map((item) => item.category))];
    days.push({
      date,
      wordCount: Math.round(reviewedMessages * (9 + random() * 16)),
      reviewedMessages,
      correctedMessages: count,
      summary: topics.length
        ? `「${topics.slice(0, 2).join('」「')}」に関する指摘がありました。同じ型の文をもう一度書いて定着させましょう。`
        : '訂正が必要なメッセージはありませんでした。',
      coverage: random() < 0.1 ? 'partial' : 'complete',
      corrections,
      phrases,
    });
  }
  return days;
}
