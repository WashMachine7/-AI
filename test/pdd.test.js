import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { pddStatus, searchPddGoods } from '../src/pdd.js';

const fakeSettings = {
  PDD_CLIENT_ID: 'unit-test-client-id',
  PDD_CLIENT_SECRET: 'unit-test-client-secret',
  PDD_PID: 'unit-test-promotion-id',
  PDD_API_ENDPOINT: 'https://pdd-unit-test.invalid/router'
};

function mockPdd(t, respond) {
  const originalFetch = globalThis.fetch;
  const originalSettings = new Map(Object.keys(fakeSettings).map((key) => [key, process.env[key]]));
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of originalSettings) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const calls = [];
  globalThis.fetch = async (url, options) => {
    const call = { url, options, form: new URLSearchParams(options.body) };
    calls.push(call);
    const payload = await respond(call);
    return { ok: true, status: 200, json: async () => payload };
  };
  Object.assign(process.env, fakeSettings);
  return calls;
}

function assertSignedRequest(call) {
  assert.equal(call.url, fakeSettings.PDD_API_ENDPOINT);
  assert.equal(call.options.method, 'POST');
  assert.match(call.options.headers['content-type'], /^application\/x-www-form-urlencoded/);
  assert.equal(call.form.get('client_id'), fakeSettings.PDD_CLIENT_ID);
  assert.equal(call.form.get('data_type'), 'JSON');
  assert.match(call.form.get('timestamp'), /^\d+$/);

  const unsignedEntries = [...call.form.entries()]
    .filter(([key]) => key !== 'sign')
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const signingInput = [fakeSettings.PDD_CLIENT_SECRET, ...unsignedEntries.flat(), fakeSettings.PDD_CLIENT_SECRET].join('');
  const expectedSignature = crypto.createHash('md5').update(signingInput, 'utf8').digest('hex').toUpperCase();
  assert.match(call.form.get('sign'), /^[A-F0-9]{32}$/);
  assert.equal(call.form.get('sign'), expectedSignature);
}

test('search and promotion requests send independently verified uppercase MD5 signatures', async (t) => {
  const calls = mockPdd(t, ({ form }) => {
    if (form.get('type') === 'pdd.ddk.goods.search') {
      return {
        goods_search_response: {
          goods_list: [{ goods_sign: 'unit-test-goods-sign', goods_name: '测试处理器', min_group_price: 69900 }]
        }
      };
    }
    assert.equal(form.get('type'), 'pdd.ddk.goods.promotion.url.generate');
    return {
      goods_promotion_url_generate_response: {
        goods_promotion_url_list: [{ goods_sign: 'unit-test-goods-sign', mobile_short_url: 'https://example.invalid/unit-test-product' }]
      }
    };
  });

  const results = await searchPddGoods('  Ryzen 5600  ', 50);

  assert.equal(calls.length, 2);
  calls.forEach(assertSignedRequest);
  assert.equal(calls[0].form.get('type'), 'pdd.ddk.goods.search');
  assert.equal(calls[0].form.get('keyword'), 'Ryzen 5600');
  assert.equal(calls[0].form.get('page'), '1');
  assert.equal(calls[0].form.get('page_size'), '20');
  assert.equal(calls[0].form.get('sort_type'), '0');
  assert.equal(calls[1].form.get('p_id'), fakeSettings.PDD_PID);
  assert.deepEqual(JSON.parse(calls[1].form.get('goods_sign_list')), ['unit-test-goods-sign']);
  assert.equal(calls[1].form.get('generate_short_url'), 'true');
  assert.equal(results[0].productUrl, 'https://example.invalid/unit-test-product');
});

test('prices convert cents to yuan while a coupon keeps the displayed price and label before coupon deduction', async (t) => {
  const calls = mockPdd(t, () => ({
    goods_search_response: {
      goods_list: [{
        goods_id: 'unit-test-coupon-product',
        goods_name: '测试显卡',
        min_group_price: '123456',
        min_normal_price: 234567,
        coupon_discount: 10000
      }]
    }
  }));

  const [result] = await searchPddGoods('测试显卡');

  assert.equal(calls.length, 1);
  assert.equal(result.price, 1234.56);
  assert.equal(result.originalPrice, 2345.67);
  assert.equal(result.couponDiscount, 100);
  assert.equal(result.priceType, '券前拼团参考价（未扣优惠券）');
  assert.doesNotMatch(result.priceType, /券后/);
  assert.equal(result.shipping, null);
});

test('zero cents stays zero and absent or invalid price fields stay unknown', async (t) => {
  const missingValues = [undefined, null, '', 'not-a-number'];
  const calls = mockPdd(t, () => ({
    goods_search_response: {
      goods_list: [
        { goods_id: 'unit-test-zero', min_group_price: 0, min_normal_price: 0, coupon_discount: 0 },
        ...missingValues.map((value, index) => ({
          goods_id: `unit-test-unknown-${index}`,
          min_group_price: value,
          min_normal_price: value,
          coupon_discount: value
        }))
      ]
    }
  }));

  const [zero, ...unknown] = await searchPddGoods('测试报价');

  assert.equal(calls.length, 1);
  assert.equal(zero.price, 0);
  assert.equal(zero.originalPrice, 0);
  assert.equal(zero.couponDiscount, 0);
  assert.equal(zero.priceType, '拼团参考价（规格与条件待核对）');
  for (const result of unknown) {
    assert.equal(result.price, null);
    assert.equal(result.originalPrice, null);
    assert.equal(result.couponDiscount, null);
    assert.doesNotMatch(result.priceType, /券后/);
  }
});

test('missing configuration returns explicit 503 errors without calling fetch', async (t) => {
  const calls = mockPdd(t, () => {
    assert.fail('fetch must never run when PDD credentials are missing');
  });
  const credentialKeys = ['PDD_CLIENT_ID', 'PDD_CLIENT_SECRET', 'PDD_PID'];

  for (const key of credentialKeys) {
    delete process.env[key];
    assert.equal(pddStatus().configured, false);
    assert.deepEqual(pddStatus().missing, [key]);
    await assert.rejects(searchPddGoods('测试处理器'), (error) => {
      assert.equal(error.statusCode, 503);
      assert.equal(error.code, 'PDD_NOT_CONFIGURED');
      assert.match(error.message, /尚未配置拼多多开放平台凭据/);
      return true;
    });
    process.env[key] = fakeSettings[key];
  }

  for (const key of credentialKeys) delete process.env[key];
  assert.deepEqual(pddStatus().missing, credentialKeys);
  await assert.rejects(searchPddGoods('测试处理器'), { statusCode: 503, code: 'PDD_NOT_CONFIGURED' });
  assert.equal(calls.length, 0);
});
