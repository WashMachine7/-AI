const siteUrlInput = document.querySelector('#siteUrl');
const currentUrlLabel = document.querySelector('#currentUrl');
const errorBox = document.querySelector('#error');
let activeTabUrl = '';

chrome.storage.local.get(['siteUrl'], (result) => {
  siteUrlInput.value = result.siteUrl || 'https://1.95.122.113/pc-build/';
});

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  activeTabUrl = tabs[0]?.url || '';
  currentUrlLabel.textContent = activeTabUrl || '无法读取当前标签页链接';
});

document.querySelector('#submit').addEventListener('click', () => {
  errorBox.hidden = true;
  let siteUrl;
  try {
    siteUrl = new URL(siteUrlInput.value.trim());
    if (!['http:', 'https:'].includes(siteUrl.protocol)) throw new Error();
  } catch {
    errorBox.textContent = '请填写有效的配置网站地址。';
    errorBox.hidden = false;
    return;
  }
  if (!activeTabUrl || !/^https?:\/\//i.test(activeTabUrl)) {
    errorBox.textContent = '请先打开一个商品页面，再点击扩展。';
    errorBox.hidden = false;
    return;
  }
  const title = document.querySelector('#title').value.trim();
  const price = Number(document.querySelector('#price').value);
  const shipping = document.querySelector('#shipping').value.trim();
  if (title.length < 2 || !Number.isFinite(price) || price <= 0 || shipping === '' || !Number.isFinite(Number(shipping)) || Number(shipping) < 0) {
    errorBox.textContent = '请填写商品标题、有效价格和运费；包邮请填 0。';
    errorBox.hidden = false;
    return;
  }

  if (!siteUrl.pathname.endsWith('/')) siteUrl.pathname += '/';
  siteUrl.search = '';
  siteUrl.hash = '';
  chrome.storage.local.set({ siteUrl: siteUrl.toString() });
  const offer = {
    marketplace: 'xianyu',
    title,
    price,
    shipping: Number(shipping),
    url: activeTabUrl,
    condition: '二手'
  };
  siteUrl.hash = new URLSearchParams({ import: JSON.stringify(offer) }).toString();
  chrome.tabs.create({ url: siteUrl.toString() });
  window.close();
});
