import { CHATGPT_ID, CLAUDE_ID, GEMINI_ID, type ProviderId } from '../src/shared/ids.ts';

export const poem = 'High tide\nLow tide\nFootprints\nGone';
export const program = 'if ready:\n    print("hi")';

// Reduced provider markup. ChatGPT renders runnable code in a CodeMirror editor.
export function formattedReply(provider: ProviderId): string {
  const verse = `<p style="white-space:pre-wrap">${provider === CLAUDE_ID ? poem.replaceAll('\n', '<br>') : poem}</p><p style="white-space:normal">One\nline<br>\nNext line</p>`;
  const list = '<ol start="3"><li>Apples<ul><li>Crisp texture</li></ul></li><li>Bananas</li></ol>';
  const table =
    '<table><thead><tr><th>Fruit</th><th>Colour</th></tr></thead><tbody><tr><td>Apple</td><td>Red | green</td></tr><tr><td>Banana</td><td>Yellow</td></tr></tbody></table>';
  const prose = verse + list + table;
  if (provider === CHATGPT_ID) {
    return `<div data-response-body>
      <div data-markdown-text-style>${prose}</div>
      <div data-dil-response><div data-client-defined-widget><div data-chatgpt-copy-code>
        <div data-code-block data-markdown-copy="code-block">
          <div data-code-block-controls><span>Python</span><button aria-label="Copy code"></button><button>Run</button></div>
          <div data-editor-search-surface><div class="cm-editor"><div class="cm-scroller">
            <div class="cm-content" contenteditable="true" role="textbox" aria-label="Edit code" data-language="python">
              <div class="cm-line"><span>if</span><span> ready:</span></div>
              <div class="cm-line"><span>    print</span><span>("hi")</span></div>
            </div>
          </div></div></div>
        </div>
      </div></div></div>
      <div class="markdown"><table><tr><td>End</td></tr></table></div>
    </div>`;
  }
  if (provider === GEMINI_ID) {
    return `<model-response><message-content><div class="markdown markdown-main-panel">${verse}${list}
      <div class="table-block-component"><response-element><table-block>
        <div class="table-block"><div class="table-content-wrapper"><div class="table-content">${table}</div></div></div>
      </table-block></response-element></div>
      <response-element><code-block><div class="code-block"><div class="formatted-code-block-internal-container">
        <div><div class="code-block-decoration"><span>Python</span><div><gem-icon-button><button aria-label="Copy code">Copy</button></gem-icon-button></div></div></div>
        <div><pre><code>${program}</code></pre></div>
      </div></div></code-block></response-element>
    </div></message-content><message-actions><copy-button><gem-icon-button><button aria-label="Copy">Copy</button></gem-icon-button></copy-button></message-actions></model-response>`;
  }
  if (provider === CLAUDE_ID) {
    return `<div class="font-claude-message"><div class="standard-markdown">${prose}
      <div role="group" aria-label="Code">
        <div>python</div>
        <div><pre><code class="language-python">${program}</code></pre></div>
        <div><button aria-label="Copy code"></button></div>
      </div>
    </div></div>`;
  }
  const sortable = table
    .replace('<table>', '<table class="rich-table">')
    .replaceAll('<th>', '<th><button type="button">')
    .replaceAll('</th>', '</button></th>');
  const activity =
    '<div data-state="closed"><button aria-expanded="false" aria-controls="progress">Thought for 1s</button></div>';
  return `<div data-message-author-role="assistant">${activity}<div class="markdown-container-style">${verse}${list}
    <div><div><div data-rich-table-ui-only><button data-menu-trigger data-popup-trigger aria-haspopup="menu" aria-label="More options">More options</button></div>
      <div><div><div>${sortable}</div></div></div>
    </div></div>
    <div class="markdown-fenced-code-root"><div data-testid="code-block"><div>
      <div><div><span>python</span><button type="button" aria-label="Copy">Copy</button></div></div>
      <div><div><pre><code>${program}</code></pre></div></div>
    </div></div></div>
  </div><button aria-label="Rewrite">Rewrite</button><button>Copy to clipboard</button><button>Read aloud</button></div>`;
}
