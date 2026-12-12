export function attachmentMarkup(type: 'html' | 'csv'): string {
  const name = `guide.${type}`;
  return `<div data-response-annotation-target>
    <div data-markdown-text-style><div><div><div><div data-dil-response>
      <p data-d-text-flow data-d-component>
        <span id="link-${type}" role="link" aria-label="Download ${name}" data-d-component data-d-inline>
          <span data-d-text-flow data-d-component data-d-inline>Download ${name} ↗</span>
        </span>
      </p>
    </div></div></div></div></div>
    <div><div><div>
      <span id="card-${type}">
        <button aria-label="Open preview of ${name}"></button>
        <span>${name}<br>${type === 'csv' ? 'Spreadsheet' : 'HTML'}</span>
        <span><span><span><button aria-label="Download file" data-state="closed"><svg></svg></button></span></span></span>
      </span>
    </div></div></div>
  </div>`;
}
