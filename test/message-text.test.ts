import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import {
  markdown,
  mergeSessionMessages,
  mergeSnapshot,
  restoreSubmittedText,
  newConversation,
  validateMessages,
} from '../src/desktop/archive.ts';
import { Reply } from '../src/desktop/reply.ts';
import { createAdapter } from '../src/preload/dom-adapter.ts';
import { savedContext } from '../src/shared/continuation.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  MISTRAL_ID,
  PROVIDER_IDS,
  type ProviderId,
} from '../src/shared/ids.ts';
import { messageText } from '../src/shared/message-text.ts';
import { conversationRecordSchema } from '../src/shared/models.ts';
import { formattedReply, poem, program } from './answer-fixture.ts';

const question = { role: 'user', content: 'Keep  my\n  spaces.' } as const;

function answerPage(provider: ProviderId, markup: string) {
  const { document, window } = parseHTML(`<html><body>${markup}</body></html>`);
  return createAdapter(provider, document, {
    location: { pathname: '/' },
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
  });
}

void test('ChatGPT code controls stay out of an answer before the editor mounts', () => {
  const markup = `<div data-response-body><div class="markdown"><p>Example</p>
    <div data-code-block><div data-code-block-controls><span>Python</span><button>Run</button></div></div>
  </div></div>`;
  const [reply] = answerPage(CHATGPT_ID, markup).messages();
  assert.ok(reply?.role === 'assistant');
  assert.equal(reply.hasLiveResult, undefined);
  assert.equal(messageText(reply), 'Example');
  assert.doesNotMatch(reply.content, /Run|Python/);
  const [interactive] = answerPage(
    CHATGPT_ID,
    markup.replace('</p>', '</p><button>Run</button>'),
  ).messages();
  assert.ok(interactive?.role === 'assistant' && interactive.hasLiveResult);
});

void test('Mistral keeps controls in table cells and ignores the table menu', () => {
  const ordinary = formattedReply(MISTRAL_ID).replaceAll('More options', 'Table actions');
  const [plain] = answerPage(MISTRAL_ID, ordinary).messages();
  assert.ok(plain?.role === 'assistant' && !plain.hasLiveResult);
  assert.doesNotMatch(messageText(plain), /Table actions|Read aloud|Thought for|Rewrite/);
  const [interactive] = answerPage(
    MISTRAL_ID,
    ordinary.replace('Apple</td>', '<button>Apple</button></td>'),
  ).messages();
  assert.ok(interactive?.role === 'assistant' && interactive.hasLiveResult);
});

void test('copy, export and selected context keep the same lists, table and program', () => {
  for (const provider of PROVIDER_IDS) {
    const adapter = answerPage(provider, formattedReply(provider));
    const record = newConversation(provider);
    record.messages = validateMessages([question, ...adapter.messages()]);
    const reply = record.messages[1];
    assert.ok(reply?.role === 'assistant' && reply.format, provider);
    assert.equal(reply.hasLiveResult, undefined, provider);
    const text = messageText(reply);
    assert.ok(text.includes(poem));
    assert.ok(text.includes('One line\nNext line'));
    assert.ok(text.includes('Next line\n\n3. Apples\n   - Crisp texture\n4. Bananas'), text);
    assert.ok(
      text.includes(
        '| Fruit | Colour |\n| --- | --- |\n| Apple | Red \\| green |\n| Banana | Yellow |',
      ),
      text,
    );
    assert.ok(text.toLowerCase().includes('```python\n' + program + '\n```'));
    assert.doesNotMatch(text, /Copy|Run|Edit code|Incomplete reply/);
    assert.ok(markdown(record).endsWith(`## You\n\n${question.content}\n\n## Reply\n\n${text}\n`));
    assert.equal(
      savedContext(record.messages, 1),
      `Earlier conversation (quoted for context)\n> Assistant: ${text.replaceAll('\n', '\n> ')}\nMy new message\n`,
    );
    assert.equal(messageText(question), question.content);
    assert.equal(savedContext(record.messages, 0), '');
  }
});

void test('fences outlast embedded backticks and preserve indentation and blank lines', () => {
  const code = '  ```js\n\n\n  log()\n  ```\n';
  assert.equal(
    messageText({
      role: 'assistant',
      content: code,
      format: [{ tag: 'pre', children: [{ tag: 'code', language: 'markdown', children: [code] }] }],
    }),
    '````markdown\n' + code + '````',
  );
  assert.equal(messageText({ role: 'assistant', content: code }), code);
});

void test('partial answers stay marked across redraws and follow-ups until the same reply finishes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writing = { verified: true, evidence: 'Temporary chat', generating: true };
  for (const status of ['stopped', 'interrupted'] as const) {
    const reply = new Reply(CHATGPT_ID, () => undefined);
    const record = newConversation(CHATGPT_ID);
    const partial = { role: 'assistant', content: 'First line' } as const;
    record.messages = [question, { ...partial }];
    reply.begin(question.content);
    reply.observe(writing);
    reply.snapshot([], record.messages);
    assert.ok(reply.updateIncomplete(record.messages));
    assert.match(markdown(record), /\[Incomplete reply\]\n\nFirst line/);
    reply.observe({
      ...writing,
      generating: false,
      ...(status === 'stopped' ? { stopped: true } : { interruption: 'reply' }),
    });
    assert.equal(reply.status, status);
    assert.equal(reply.updateIncomplete(record.messages), false);
    const saved = conversationRecordSchema.parse(record);
    saved.messages = mergeSessionMessages(
      saved.messages,
      [question, partial, { role: 'user', content: 'Next' }, partial],
      0,
    );
    assert.equal(markdown(saved).match(/Incomplete reply/g)?.length, 1);
    assert.match(savedContext(saved.messages, 3), /Assistant: \[Incomplete reply\]/);
    assert.doesNotMatch(savedContext(saved.messages, 1), /Incomplete reply/);
    if (status === 'stopped') continue;
    reply.observe({ ...writing, generating: false });
    const recovered = [
      question,
      { ...partial, content: 'First line and last', incomplete: true as const },
    ];
    reply.snapshot(record.messages, recovered);
    t.mock.timers.tick(3000);
    assert.equal(reply.status, 'complete');
    assert.ok(reply.updateIncomplete(recovered));
    assert.doesNotMatch(markdown({ ...record, messages: recovered }), /Incomplete reply/);
    reply.observe({ ...writing, generating: false, interruption: 'reply' });
    assert.ok(reply.updateIncomplete(recovered));
    assert.match(markdown({ ...record, messages: recovered }), /Incomplete reply/);
  }
});

for (const [layout, answer] of [
  ['quoted code', '3. Apples\n   - Crisp\n\n```python\n    print(42)\n```'],
  ['a nested list', '3. Apples\n   - Crisp'],
  ['a blank line', 'Apples\n\nBananas'],
] as const) {
  void test(`reflowed context with ${layout} preserves the exact new question`, () => {
    const saved = [{ role: 'assistant', content: answer }] as const;
    const prefix = savedContext(saved, 1);
    const question = 'Use `a  b` next.';
    const text = prefix + question;
    const continuation = { text, count: 1, question };
    for (const rendered of [
      prefix.replace(/\s+/g, ' '),
      prefix
        .split('\n')
        .map(line => line.trim().replace(/\s+/g, ' '))
        .join('\n\n'),
    ]) {
      const echo = rendered + question;
      for (const content of [
        echo,
        echo.replace('Apples', 'Pears'),
        ...(answer.includes('42') ? [echo.replace('42', '43')] : []),
        echo.replace('a  b', 'a  c'),
        echo.replace('a  b', 'a b'),
        echo.replace('next.', 'last.'),
      ]) {
        const row = { role: 'user', turnKey: 'first', content } as const;
        const messages = [{ ...row }];
        restoreSubmittedText(messages, new Map(), continuation, [], [], continuation);
        assert.equal(messages[0]?.content, content === echo ? text : content);
        const merged = mergeSnapshot(saved, [row], continuation);
        assert.deepEqual(merged.at(-1), {
          role: 'user',
          content: content === echo ? question : content,
          includedMessages: content === echo ? 1 : 0,
        });
      }
    }
  });
}

void test('Gemini can collapse prose list indentation only when every item and the question match', () => {
  const saved = [
    { role: 'user', content: 'Give a short greeting.' },
    { role: 'assistant', content: 'Apple\n\n3. Banana\n   - Yellow' },
  ] as const;
  const question = 'Keep `x` intact. Reply only DONE.';
  const continuation = { text: savedContext(saved, 2) + question, count: 2, question };
  const gemini = [
    'Earlier conversation (quoted for context)',
    '> You: Give a short greeting.',
    '> Assistant: Apple',
    '>',
    '> 3. Banana',
    '> - Yellow',
    'My new message',
    question,
  ].join('\n');
  const missing =
    'Earlier conversation (quoted for context)\n\nYou: Give a short greeting.\nAssistant: Apple\n\nMy new message\nKeep x intact. Reply only DONE.';
  for (const content of [
    gemini,
    missing,
    'Earlier conversation (quoted for context)',
    question,
    gemini.replace('3. Banana', '2. Banana'),
    gemini.replace('Yellow', 'Orange'),
    gemini.replace('> - Yellow\n', ''),
    gemini.replace('> 3. Banana\n', ''),
    gemini.replace('`x`', '`y`'),
    gemini.replace('DONE.', 'DONE!'),
  ]) {
    const row = { role: 'user', turnKey: 'first', content } as const;
    const pair = [{ ...row }, { role: 'assistant' as const, turnKey: 'reply', content: 'DONE' }];
    const submitted = new Map<string, string>();
    restoreSubmittedText(pair, submitted, continuation, [], [], continuation);
    const verified = content === gemini;
    assert.equal(submitted.get('first'), verified ? continuation.text : undefined);
    assert.deepEqual(mergeSnapshot(saved, pair, continuation).at(-2), {
      role: 'user',
      content: verified ? question : content,
      includedMessages: verified ? 2 : 0,
    });
  }
});

void test('a header alone can restore quoted prose but cannot confirm lists at any quote depth', () => {
  const lists = [
    '* Banana',
    '+ Banana',
    '- Banana',
    '1) Banana',
    '3. Banana',
    '-\n  Banana',
    '> -\n>   Banana',
    '>> 1.\n>>    Banana',
    '> * Banana',
    '>> 1. Banana',
    'Bananas\n> - Yellow',
    '> > + Banana',
    '  >\t>2)\tBanana',
  ];
  const prose = ['Use npm.', '> Use npm.', '>> Plain text', 'Notes\n> 1.5 kg of fruit'];
  for (const role of ['user', 'assistant'] as const) {
    for (const value of [...lists, ...prose]) {
      const saved = [{ role, content: value }];
      const question = 'Which fruit?';
      const continuation = { text: savedContext(saved, 1) + question, count: 1, question };
      for (const content of ['Earlier conversation (quoted for context)', continuation.text]) {
        const rows = [{ role: 'user' as const, turnKey: 'first', content }];
        const submitted = new Map<string, string>();
        restoreSubmittedText(rows, submitted, continuation, [], [], continuation);
        const verified = content === continuation.text || prose.includes(value);
        assert.equal(submitted.get('first'), verified ? continuation.text : undefined, value);
        assert.deepEqual(
          mergeSnapshot(saved, rows, continuation).at(-1),
          {
            role: 'user',
            content: verified ? question : content,
            includedMessages: verified ? 1 : 0,
          },
          value,
        );
      }
    }
  }
});

void test('Claude must show the list at the same quote depth before restoring the question', () => {
  for (const [source, list] of [
    ['> * Banana', '<blockquote><ul><li>Banana</li></ul></blockquote>'],
    [
      '>> 3. Banana',
      '<blockquote><blockquote><ol start="3"><li>Banana</li></ol></blockquote></blockquote>',
    ],
  ] as const) {
    const saved = [
      { role: 'user', content: 'Give a short greeting.' },
      { role: 'assistant', content: '> Keep this sentence.\n' + source },
    ] as const;
    const question = 'Keep `x` intact. Reply only DONE.';
    const continuation = { text: savedContext(saved, 2) + question, count: 2, question };
    for (const markup of [
      list,
      '',
      list.replace('Banana', 'Pear'),
      list.replace('<li>', '<li hidden>'),
      '<ul><li>Banana</li></ul>',
      '<blockquote>' + list + '</blockquote>',
      source.startsWith('>>')
        ? list.replace('start="3"', 'start="4"')
        : list.replaceAll('ul', 'ol'),
    ]) {
      const [row] = answerPage(
        CLAUDE_ID,
        `<div data-testid="user-message">
      <p class="whitespace-pre-wrap">Earlier conversation (quoted for context)</p>
      <blockquote><p class="whitespace-pre-wrap">You: Give a short greeting.<br>Assistant: &gt; Keep this sentence.</p>${markup}</blockquote>
      <p class="whitespace-pre-wrap">My new message<br>Keep <code>x</code> intact. Reply only DONE.</p>
    </div>`,
      ).messages();
      assert.ok(row?.role === 'user');
      const pair = [
        { ...row, turnKey: 'first' },
        { role: 'assistant' as const, turnKey: 'reply', content: 'DONE' },
      ];
      const verified = markup === list;
      const submitted = new Map<string, string>();
      restoreSubmittedText(pair, submitted, continuation, [], [], continuation);
      assert.equal(submitted.get('first'), verified ? continuation.text : undefined, markup);
      assert.deepEqual(
        mergeSnapshot(saved, pair, continuation).at(-2),
        {
          role: 'user',
          content: verified ? question : row.content,
          includedMessages: verified ? 2 : 0,
        },
        markup,
      );
    }
  }
});

void test('Claude keeps prose and list items together inside a nested quote', () => {
  const saved = [
    { role: 'user', content: 'Give a short greeting.' },
    { role: 'assistant', content: 'Answer:\n> Keep this sentence.\n> * Banana' },
  ] as const;
  const question = 'Keep `x` intact. Reply only DONE.';
  const continuation = { text: savedContext(saved, 2) + question, count: 2, question };
  const literal = '<p class="whitespace-pre-wrap">Keep this sentence.<br>* Banana</p>';
  const list = '<p class="whitespace-pre-wrap">Keep this sentence.</p><ul><li>Banana</li></ul>';
  for (const inner of [
    literal,
    list,
    literal.replace('Banana', 'Pear'),
    literal.replace('<br>* Banana', ''),
    list.replace('Keep', 'Change'),
    list.replace('<li>', '<li hidden>'),
    '<blockquote>' + literal + '</blockquote>',
  ]) {
    const [row] = answerPage(
      CLAUDE_ID,
      `<div data-testid="user-message">
      <p class="whitespace-pre-wrap">Earlier conversation (quoted for context)</p>
      <blockquote><p class="whitespace-pre-wrap">You: Give a short greeting.<br>Assistant: Answer:</p><blockquote>${inner}</blockquote></blockquote>
      <p class="whitespace-pre-wrap">My new message<br>Keep <code>x</code> intact. Reply only DONE.</p>
    </div>`,
    ).messages();
    assert.ok(row?.role === 'user');
    const rows = [{ ...row, turnKey: 'first' }];
    const submitted = new Map<string, string>();
    const verified = inner === literal || inner === list;
    restoreSubmittedText(rows, submitted, continuation, [], [], continuation);
    assert.equal(submitted.get('first'), verified ? continuation.text : undefined, inner);
    assert.deepEqual(
      mergeSnapshot(saved, rows, continuation).at(-1),
      {
        role: 'user',
        content: verified ? question : row.content,
        includedMessages: verified ? 2 : 0,
      },
      inner,
    );
  }
});

void test('ordinary Claude prompts keep their original list capture outside continuations', () => {
  const [row] = answerPage(
    CLAUDE_ID,
    `<div data-testid="user-message">
    <p class="whitespace-pre-wrap">Keep <code>x</code>.</p>
    <blockquote><blockquote><ul><li>Banana</li></ul></blockquote></blockquote>
  </div>`,
  ).messages();
  assert.equal(row?.content, 'Keep x.\n\n- Banana');
});

void test('Claude must show every item in the numbered list inside the quoted history', () => {
  const saved = [
    { role: 'user', content: 'Give a short greeting.' },
    { role: 'assistant', content: 'Apple\n\n3. Banana\n   - Yellow' },
  ] as const;
  const question = 'Keep `x` intact. Reply only DONE.';
  const continuation = { text: savedContext(saved, 2) + question, count: 2, question };
  const list = '<ol start="3"><li>Banana<ul><li>Yellow</li></ul></li></ol>';
  for (const markup of [
    list,
    '',
    list.replace('start="3"', 'start="4"'),
    list.replace('Banana', 'Pear'),
    list.replace('Yellow', 'Orange'),
    list.replace('<ul>', '<ul hidden>'),
  ]) {
    const [row] = answerPage(
      CLAUDE_ID,
      `<div data-testid="user-message">
      <p class="whitespace-pre-wrap">Earlier conversation (quoted for context)</p>
      <blockquote><p class="whitespace-pre-wrap">You: Give a short greeting.<br>Assistant: Apple</p>${markup}</blockquote>
      <p class="whitespace-pre-wrap">My new message<br>Keep <code class="whitespace-pre-wrap">x</code> intact. Reply only DONE.</p>
      <button>Edit</button>
    </div>`,
    ).messages();
    assert.ok(row?.role === 'user');
    const verified = markup === list;
    if (verified)
      assert.ok(
        row.content.includes('Apple\n\n3. Banana\n   - Yellow\n\nMy new message'),
        row.content,
      );
    const pair = [
      { ...row, turnKey: 'first' },
      { role: 'assistant' as const, turnKey: 'reply', content: 'DONE' },
    ];
    restoreSubmittedText(pair, new Map(), continuation, [], [], continuation);
    assert.equal(pair[0]?.content, verified ? continuation.text : row.content);
    assert.deepEqual(mergeSnapshot(saved, pair, continuation).at(-2), {
      role: 'user',
      content: verified ? question : row.content,
      includedMessages: verified ? 2 : 0,
    });
  }
});

void test('Mistral can escape backticks and separate paragraphs in a separately matched question', () => {
  const saved = [
    { role: 'user', content: 'Give a short greeting.' },
    { role: 'assistant', content: 'Apple\n\n3. Banana\n   - Yellow' },
  ] as const;
  const quote = [
    'Earlier conversation (quoted for context)',
    '\\> You: Give a short greeting.',
    '\\> Assistant: Apple',
    '\\> ',
    '\\> 3. Banana',
    '\\>    - Yellow',
    'My new message',
    '',
  ].join('\n\n');
  for (const [question, rendered] of [
    ['Keep `x` intact. Reply only DONE.', 'Keep \\`x\\` intact. Reply only DONE.'],
    ['Keep `x  y` intact. Reply only DONE.', 'Keep \\`x  y\\` intact. Reply only DONE.'],
    ['Keep it intact.\nReply only DONE.', 'Keep it intact.\n\nReply only DONE.'],
    ['Keep `x  y` intact.\nReply only DONE.', 'Keep \\`x  y\\` intact.\n\nReply only DONE.'],
  ] as const) {
    const text = savedContext(saved, 2) + question;
    const continuation = { text, count: 2, question };
    const escaped = quote + rendered;
    for (const content of [
      escaped,
      quote + question,
      escaped.replace('Yellow', 'Red'),
      escaped.replace('3. Banana', '2. Banana'),
      escaped.replace('`x', '`z'),
      escaped.replace('\\`x', '`x'),
      escaped.replace('DONE.', 'DONE!'),
      escaped.replace('`x', '` x'),
      escaped.replace('x  y', 'x y'),
      escaped.replace('intact.\n\nReply', 'intact.\n\n\nReply'),
    ]) {
      const verified = content === escaped || content === quote + question;
      const row = { role: 'user', turnKey: 'first', content } as const;
      const messages = [{ ...row }];
      restoreSubmittedText(messages, new Map(), continuation, [], [], continuation);
      assert.equal(messages[0]?.content, verified ? text : content);
      assert.deepEqual(mergeSnapshot(saved, [row], continuation).at(-1), {
        role: 'user',
        content: verified ? question : content,
        includedMessages: verified ? 2 : 0,
      });
    }
  }
});

void test('list-shaped lines inside code must keep their indentation', () => {
  const saved = [
    { role: 'assistant', content: 'Apple\n\n```text\n3. Banana\n   - Yellow\n```' },
  ] as const;
  const question = 'Keep `x  y` intact.';
  const text = savedContext(saved, 1) + question;
  const continuation = { text, count: 1, question };
  const echo = text.replace('> \n', '>\n').replace('>    - Yellow', '> - Yellow');
  const messages = [{ role: 'user' as const, turnKey: 'first', content: echo }];
  restoreSubmittedText(messages, new Map(), continuation, [], [], continuation);
  assert.equal(messages[0]?.content, echo);
  assert.deepEqual(mergeSnapshot(saved, messages, continuation).at(-1), {
    role: 'user',
    content: echo,
    includedMessages: 0,
  });
});

void test('Gemini trims quoted code line endings but keeps indentation and the new question', () => {
  const saved = [
    { role: 'assistant', content: '```python\nif ready:  \n    \n\n    print(42)\t\n```' },
  ] as const;
  const question = 'Use `a  b` next.';
  const text = savedContext(saved, 1) + question;
  const continuation = { text, count: 1, question };
  const content = text.replace(
    '> if ready:  \n>     \n> \n>     print(42)\t\n',
    '> if ready:\n>\n>\n>     print(42)\n',
  );
  assert.notEqual(content, text);
  const row = { role: 'user', content } as const;
  const messages = [{ ...row, turnKey: 'first' }];
  restoreSubmittedText(messages, new Map(), continuation, [], [], continuation);
  assert.equal(messages[0]?.content, text);
  assert.deepEqual(mergeSnapshot(saved, [row], continuation).at(-1), {
    role: 'user',
    content: question,
    includedMessages: 1,
  });
  for (const changed of [
    row.content.replace('    print', '  print'),
    row.content.replace('42', '43'),
    row.content.replace('a  b', 'a b'),
  ]) {
    const altered = [{ ...row, content: changed, turnKey: 'first' }];
    restoreSubmittedText(altered, new Map(), continuation, [], [], continuation);
    assert.equal(altered[0]?.content, changed);
    assert.equal(mergeSnapshot(saved, altered, continuation).at(-1)?.content, changed);
  }
});

void test('a nested list beside its parent item keeps the parent numbering', () => {
  const [answer] = answerPage(
    CHATGPT_ID,
    `<div data-response-body><div class="markdown">
    <ol start="10"><li>Apples</li><ul><li>Crisp</li><li>Sweet</li></ul><li>Bananas</li></ol>
  </div></div>`,
  ).messages();
  assert.ok(answer?.role === 'assistant');
  assert.equal(messageText(answer), '10. Apples\n    - Crisp\n    - Sweet\n11. Bananas');
});

void test('only an explicit true marks an archived reply incomplete', () => {
  for (const incomplete of [false, null, 'true', 1]) {
    const row = { role: 'assistant', content: 'Finished' };
    assert.deepEqual(validateMessages([{ ...row, incomplete }]), [row]);
  }
});

void test('Claude, Mistral and Gemini echoes preserve the exact question after quoted code', () => {
  const saved = [
    { role: 'user', content: 'Show two fruits.' },
    {
      role: 'assistant',
      content:
        '1. Pear\n2. Lemon\n\n| Fruit | Color |\n| --- | --- |\n| Pear | Green |\n| Lemon | Yellow |\n\n```python\nprint("mango")\n```',
    },
  ] as const;
  const question = 'Reply only with the word DONE.';
  const continuation = { text: savedContext(saved, 2) + question, count: 2, question };
  const claude = [
    'Earlier conversation (quoted for context)',
    '',
    'You: Show two fruits.',
    'Assistant: 1. Pear',
    '2. Lemon',
    '',
    '| Fruit | Color |',
    '| --- | --- |',
    '| Pear | Green |',
    '| Lemon | Yellow |',
    '',
    'print("mango")',
    '',
    'My new message',
    question,
  ].join('\n');
  const mistral = [
    'Earlier conversation (quoted for context)',
    '\\> You: Show two fruits.',
    '\\> Assistant: 1. Pear',
    '\\> 2. Lemon',
    '\\> ',
    '\\> | Fruit | Color |',
    '\\> | --- | --- |',
    '\\> | Pear | Green |',
    '\\> | Lemon | Yellow |',
    '\\> ',
    '\\> \\`\\`\\`python',
    '\\> print("mango")',
    '\\> \\`\\`\\`',
    'My new message',
    question,
  ].join('\n\n');
  const gemini = continuation.text
    .replace('\n> \n> | Fruit', '\n>\n> | Fruit')
    .replace('\n> \n> ```python', '\n>\n> ```python');
  assert.equal(gemini.split('\n').filter(line => line === '>').length, 2);
  for (const echo of [claude, mistral, gemini]) {
    const row = { role: 'user', turnKey: 'first', content: echo } as const;
    const pair = [{ ...row }, { role: 'assistant' as const, content: 'DONE', turnKey: 'answer' }];
    const submitted = new Map<string, string>();
    restoreSubmittedText(pair, submitted, continuation, [], [], continuation);
    assert.equal(submitted.get('first'), continuation.text);
    assert.equal(pair[0]?.content, continuation.text);
    assert.deepEqual(mergeSnapshot(saved, pair, continuation).at(-2), {
      role: 'user',
      content: question,
      includedMessages: 2,
    });
    for (const changed of [
      echo.replace('mango', 'pear'),
      echo.replace('DONE.', 'DONE!'),
      echo.replace('2. Lemon', '3. Lemon'),
      echo.replace('Pear | Green', 'Pear | Red'),
      ...(echo === gemini ? [echo.replace('> print', '>print'), echo.replace('>\n', '> x\n')] : []),
    ]) {
      const altered = [{ ...row, content: changed }];
      restoreSubmittedText(altered, new Map(), continuation, [], [], continuation);
      assert.equal(altered[0]?.content, changed);
      assert.equal(mergeSnapshot(saved, altered, continuation).at(-1)?.content, changed);
    }
  }
});
