import crypto from 'node:crypto';

const DEFAULT_ENDPOINT = 'https://gw-api.pinduoduo.com/api/router';

export function pddStatus() {
  const configured = Boolean(process.env.PDD_CLIENT_ID && process.env.PDD_CLIENT_SECRET && process.env.PDD_PID);
  return {
    configured,
    source: '拼多多多多进宝官方接口',
    missing: [
      !process.env.PDD_CLIENT_ID && 'PDD_CLIENT_ID',
      !process.env.PDD_CLIENT_SECRET && 'PDD_CLIENT_SECRET',
      !process.env.PDD_PID && 'PDD_PID'
    ].filter(Boolean)
  };
}

function makeSignature(params, secret) {
  const joined = Object.keys(params)
    .filter((key) => key !== 'sign' && params[key] !== undefined && params[key] !== null)
    .sort()
    .map((key) => `${key}${params[key]}`)
    .join('');
  return crypto.createHash('md5').update(`${secret}${joined}${secret}`).digest('hex').toUpperCase();
}

async function callPddApi(type, fields) {
  const status = pddStatus();
  if (!status.configured) {
    const error = new Error('尚未配置拼多多开放平台凭据。');
    error.statusCode = 503;
    error.code = 'PDD_NOT_CONFIGURED';
    throw error;
  }

  const params = {
    client_id: process.env.PDD_CLIENT_ID,
    data_type: 'JSON',
    timestamp: Math.floor(Date.now() / 1000),
    type,
    ...fields
  };
  params.sign = makeSignature(params, process.env.PDD_CLIENT_SECRET);

  const response = await fetch(process.env.PDD_API_ENDPOINT || DEFAULT_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])),
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    const error = new Error(`拼多多接口暂时无法访问（HTTP ${response.status}）。`);
    error.statusCode = 502;
    error.code = 'PDD_HTTP_ERROR';
    throw error;
  }

  const data = await response.json();
  if (data.error_response) {
    const error = new Error(data.error_response.error_msg || '拼多多接口返回错误。');
    error.statusCode = 502;
    error.code = `PDD_${data.error_response.error_code || 'API_ERROR'}`;
    throw error;
  }
  return data;
}

function centsToYuan(value) {
  if (value === undefined || value === null || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount) / 100 : null;
}

export async function searchPddGoods(keyword, pageSize = 10) {
  const safeKeyword = String(keyword || '').trim();
  if (safeKeyword.length < 2 || safeKeyword.length > 80) {
    const error = new Error('请输入 2 到 80 个字符的商品关键词。');
    error.statusCode = 400;
    error.code = 'INVALID_KEYWORD';
    throw error;
  }

  const search = await callPddApi('pdd.ddk.goods.search', {
    keyword: safeKeyword,
    page: 1,
    page_size: Math.min(Math.max(Number(pageSize) || 10, 1), 20),
    sort_type: 0
  });
  const list = search.goods_search_response?.goods_list || [];
  const goodsWithSign = list.filter((item) => item.goods_sign);
  let linkMap = new Map();

  if (goodsWithSign.length && process.env.PDD_PID) {
    try {
      const links = await callPddApi('pdd.ddk.goods.promotion.url.generate', {
        p_id: process.env.PDD_PID,
        goods_sign_list: JSON.stringify(goodsWithSign.slice(0, 20).map((item) => item.goods_sign)),
        generate_short_url: true
      });
      const generated = links.goods_promotion_url_generate_response?.goods_promotion_url_list || [];
      linkMap = new Map(generated.map((item) => [item.goods_sign, item.mobile_short_url || item.url || item.mobile_url || '']));
    } catch {
      // Search results remain useful when promotion link generation is unavailable.
    }
  }

  return list.map((item) => ({
    id: String(item.goods_sign || item.goods_id || item.goods_name || crypto.randomUUID()),
    title: item.goods_name || '未命名商品',
    brand: item.mall_name || '',
    imageUrl: item.goods_thumbnail_url || item.goods_image_url || '',
    price: centsToYuan(item.min_group_price),
    originalPrice: centsToYuan(item.min_normal_price),
    couponDiscount: centsToYuan(item.coupon_discount),
    priceType: Number(item.coupon_discount) > 0 ? '券前拼团参考价（未扣优惠券）' : '拼团参考价（规格与条件待核对）',
    productUrl: linkMap.get(item.goods_sign) || item.goods_detail_url || '',
    salesTip: item.sales_tip || '',
    goodsSign: item.goods_sign || '',
    fetchedAt: new Date().toISOString(),
    shipping: null,
    condition: '全新'
  }));
}
