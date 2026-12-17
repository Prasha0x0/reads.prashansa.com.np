class LibraryImport extends HTMLElement {
  connectedCallback() {
    const input = this.querySelector('input')!;
    this.querySelector('button')!.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      if (!input.files?.length) return;
      document.getElementById('import-status')!.textContent =
        'File selected. Library matching is not available in this build.';
      input.value = '';
    });
  }
}

customElements.define('library-import', LibraryImport);
