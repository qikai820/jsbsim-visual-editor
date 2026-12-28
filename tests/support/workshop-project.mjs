// Exercise the same selector in the host toolbar or in standalone workshop.html.
export async function selectProject({ ev, until }, id) {
  const element = "document.querySelector('.workshop-project select') || (document.querySelector('iframe[title=组装车间],iframe')?.contentDocument ?? document).getElementById('project')";
  await ev(`(() => {
    const input = ${element};
    input.value = '${id}';
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await until(`(${element})?.value === '${id}' && (document.querySelector('iframe[title=组装车间],iframe')?.contentDocument ?? document).body.dataset.project === '${id}'`);
}
