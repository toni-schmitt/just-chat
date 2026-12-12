import { CHATGPT_ID, CLAUDE_ID, GEMINI_ID, type ProviderId } from '../src/shared/ids.ts';

export const poem = 'High tide\nLow tide\nFootprints\nGone';
export const program = 'if ready:\n    print("hi")';

// Reduced provider markup. ChatGPT renders runnable code in a CodeMirror editor.
export function formattedReply(provider: ProviderId): string {
  const verse = `<p style="white-space:pre-wrap">${provider === CLAUDE_ID ? poem.replaceAll('\n', '<br>') : poem}</p><p style="white-space:normal">One\nline<br>\nNext line</p>`;
  const header =
    '<div class="code-header"><span>Python</span><button aria-label="Copy code">Copy</button></div>';
  if (provider === CHATGPT_ID) {
    return `<div data-response-body>
      <div data-markdown-text-style>${verse}</div>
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
    return `<model-response><message-content><div class="markdown markdown-main-panel">${verse}<code-block>${header}<pre><code>${program}</code></pre></code-block></div></message-content></model-response>`;
  }
  if (provider === CLAUDE_ID) {
    return `<div class="font-claude-message"><div class="standard-markdown">${verse}
      <div role="group" aria-label="Code">
        <div>python</div>
        <div><pre><code class="language-python">${program}</code></pre></div>
        <div><button aria-label="Copy code"></button></div>
      </div>
    </div></div>`;
  }
  return `<div data-message-author-role="assistant"><div class="prose">${verse}
    <div data-testid="code-block"><div>
      <div><div><span>python</span></div><button aria-label="Copy">Copy</button></div>
      <div><div><pre><code>${program}</code></pre></div></div>
    </div></div>
  </div></div>`;
}
