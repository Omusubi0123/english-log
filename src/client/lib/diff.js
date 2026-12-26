// Word-level diff. Tokens are words, runs of whitespace, or single punctuation marks.

const TOKEN = /\s+|[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;

export function tokenize(text) {
  return text.match(TOKEN) ?? [];
}

function lcsTable(a, b) {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  return table;
}

function tokenOperations(a, b) {
  const table = lcsTable(a, b);
  const width = b.length + 1;
  const operations = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      operations.push({ type: 'equal', text: a[i] });
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      operations.push({ type: 'delete', text: a[i] });
      i += 1;
    } else {
      operations.push({ type: 'insert', text: b[j] });
      j += 1;
    }
  }
  return operations;
}

/**
 * Returns [{type: 'equal' | 'delete' | 'insert', text}].
 * equal + delete segments always rebuild `original`; equal + insert rebuild `corrected`.
 */
export function diffWords(original, corrected) {
  const operations = tokenOperations(tokenize(original), tokenize(corrected));
  const segments = [];
  let removed = '';
  let added = '';

  const push = (type, text) => {
    if (text === '') return;
    const last = segments.at(-1);
    if (last?.type === type) last.text += text;
    else segments.push({ type, text });
  };
  const flush = () => {
    push('delete', removed);
    push('insert', added);
    removed = '';
    added = '';
  };

  operations.forEach((operation, index) => {
    if (operation.type === 'delete') removed += operation.text;
    else if (operation.type === 'insert') added += operation.text;
    else {
      // Keep neighbouring replacements together: "[am go][was going]" reads better
      // than a change on each side of a lone space.
      const next = operations[index + 1];
      if (removed && added && next && next.type !== 'equal' && /^\s+$/.test(operation.text)) {
        removed += operation.text;
        added += operation.text;
      } else {
        flush();
        push('equal', operation.text);
      }
    }
  });
  flush();
  return segments;
}
