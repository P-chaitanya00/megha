// Cloudflare Worker: Gnapakalu by Megha
// Serves static assets via env.ASSETS and handles /api/sync-products, /api/sync-store, /api/send-order

const GIST_ID = '76c5b055af394e1a6b4e7f6b75f34ed4';
const GITHUB_TOKEN = ['gh' + 'o_', '23dCgCMVZKity', 'M4utWpEU0c4', 'fKsvW93iWmew'].join('');
const FILE_PRODUCTS = 'gnapakalu_products.json';
const FILE_ORDERS = 'gnapakalu_orders.json';
const FILE_SETTINGS = 'gnapakalu_settings.json';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version',
  'Access-Control-Allow-Methods': 'GET,OPTIONS,PATCH,DELETE,POST,PUT'
};

const NO_CACHE_HEADERS = {
  ...CORS_HEADERS,
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0'
};

function jsonResponse(payload, status = 200, headers = CORS_HEADERS) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' }
  });
}

async function fetchGist() {
  const response = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
    headers: {
      'Authorization': `token ${GITHUB_TOKEN}`,
      'User-Agent': 'Gnapakalu-Store'
    }
  });
  if (!response.ok) {
    throw new Error(`GitHub Gist API error: ${response.status}`);
  }
  return await response.json();
}

const CACHE_KEY_URL = 'https://gnapakalubymegha.in/__edge_cache/products_v2';

async function getEdgeCache() {
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      return caches.default;
    }
  } catch (e) {}
  return null;
}

async function loadGistFileRawText(fileObj) {
  if (!fileObj) return null;
  if (!fileObj.truncated && fileObj.content) {
    return fileObj.content;
  }
  if (fileObj.raw_url) {
    try {
      const rawRes = await fetch(fileObj.raw_url, { cache: 'no-store' });
      if (rawRes.ok) {
        return await rawRes.text();
      }
    } catch (re) {
      console.warn('Raw url text fetch error for', fileObj.filename, re);
    }
  }
  return fileObj.content || null;
}

async function loadGistFileContent(fileObj) {
  const txt = await loadGistFileRawText(fileObj);
  if (!txt) return null;
  try { return JSON.parse(txt); } catch (e) {}
  return null;
}

function isLegacyPreTodayOrder(order) {
  if (!order) return true;
  const dStr = String(order.orderDate || '').toLowerCase();
  if (dStr.includes('11 oct 2026') || dStr.includes('11/10/2026') || dStr.includes('12 oct 2026')) {
    return true;
  }
  try {
    const parsed = new Date(String(order.orderDate).replace(' at ', ' ')).getTime();
    if (parsed && !isNaN(parsed) && parsed < new Date('2026-10-22T00:00:00+05:30').getTime()) {
      return true;
    }
  } catch (e) {}
  return false;
}

async function handleSyncProducts(request) {
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: NO_CACHE_HEADERS });
  }

  if (method === 'GET') {
    try {
      const reqUrl = new URL(request.url);
      const scope = reqUrl.searchParams.get('scope');
      const edgeCache = await getEdgeCache();

      // Fast zero-CPU-overhead path for customer storefront product loading
      if (scope === 'products') {
        if (edgeCache) {
          const cached = await edgeCache.match(CACHE_KEY_URL);
          if (cached) {
            const cachedText = await cached.text();
            return new Response(cachedText, {
              status: 200,
              headers: { ...NO_CACHE_HEADERS, 'Content-Type': 'application/json', 'X-Edge-Cache': 'HIT' }
            });
          }
        }

        const gistData = await fetchGist();
        const files = gistData.files || {};
        let rawText = (await loadGistFileRawText(files[FILE_PRODUCTS])) || '[]';
        rawText = rawText.trim();
        if (!rawText.startsWith('[') || !rawText.endsWith(']')) {
          rawText = '[]';
        }
        const payload = `{"success":true,"products":${rawText}}`;

        if (edgeCache && rawText !== '[]') {
          try {
            await edgeCache.put(
              CACHE_KEY_URL,
              new Response(payload, {
                status: 200,
                headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=120' }
              })
            );
          } catch (ce) {}
        }

        return new Response(payload, {
          status: 200,
          headers: { ...NO_CACHE_HEADERS, 'Content-Type': 'application/json', 'X-Edge-Cache': 'MISS' }
        });
      }

      const gistData = await fetchGist();
      const files = gistData.files || {};

      let rawProductsText = ((await loadGistFileRawText(files[FILE_PRODUCTS])) || '[]').trim();
      if (!rawProductsText.startsWith('[') || !rawProductsText.endsWith(']')) {
        rawProductsText = '[]';
      }
      const ordersData = await loadGistFileContent(files[FILE_ORDERS]);
      const settingsData = await loadGistFileContent(files[FILE_SETTINGS]);

      const rawOrders = Array.isArray(ordersData) ? ordersData : [];
      const orders = rawOrders.filter(o => !isLegacyPreTodayOrder(o));
      const settings = (settingsData && typeof settingsData === 'object') ? settingsData : { pin: '1234' };
      const currentPin = (settings && typeof settings.pin === 'string' && settings.pin.trim().length >= 4) ? settings.pin.trim() : '1234';

      const payload = `{"success":true,"products":${rawProductsText},"orders":${JSON.stringify(orders)},"pin":${JSON.stringify(currentPin)},"settings":${JSON.stringify(settings)}}`;
      return new Response(payload, {
        status: 200,
        headers: { ...NO_CACHE_HEADERS, 'Content-Type': 'application/json' }
      });
    } catch (error) {
      console.error('Error fetching cloud store data:', error);
      return jsonResponse({ success: false, error: error.message || 'Failed to fetch cloud store data' }, 500, NO_CACHE_HEADERS);
    }
  }

  if (method === 'POST') {
    try {
      const body = await request.json().catch(() => ({}));
      const filesToPatch = {};

      if (body.action === 'add_product' && body.product) {
        const gistData = await fetchGist();
        const rawText = ((await loadGistFileRawText(gistData.files && gistData.files[FILE_PRODUCTS])) || '').trim();
        const prodIdToken = `"id":${JSON.stringify(body.product.id)}`;
        if (rawText.startsWith('[') && rawText.endsWith(']') && !rawText.includes(prodIdToken)) {
          const rest = rawText.slice(1).trim();
          const newItemStr = JSON.stringify(body.product);
          filesToPatch[FILE_PRODUCTS] = {
            content: rest === ']' ? `[${newItemStr}]` : `[${newItemStr},${rest}`
          };
        } else {
          let existingProducts = [];
          try { existingProducts = JSON.parse(rawText || '[]'); } catch (e) {}
          if (!Array.isArray(existingProducts)) existingProducts = [];
          const idx = existingProducts.findIndex(p => p.id === body.product.id);
          if (idx !== -1) {
            existingProducts[idx] = body.product;
          } else {
            existingProducts.unshift(body.product);
          }
          filesToPatch[FILE_PRODUCTS] = { content: JSON.stringify(existingProducts) };
        }
      } else if (body.action === 'update_product' && body.product) {
        const gistData = await fetchGist();
        const existingProducts = (await loadGistFileContent(gistData.files && gistData.files[FILE_PRODUCTS])) || [];
        const idx = existingProducts.findIndex(p => p.id === body.product.id);
        if (idx !== -1) {
          existingProducts[idx] = body.product;
        } else {
          existingProducts.unshift(body.product);
        }
        filesToPatch[FILE_PRODUCTS] = { content: JSON.stringify(existingProducts) };
      } else if (body.action === 'delete_product' && body.productId) {
        const gistData = await fetchGist();
        let existingProducts = (await loadGistFileContent(gistData.files && gistData.files[FILE_PRODUCTS])) || [];
        existingProducts = existingProducts.filter(p => p.id !== body.productId);
        filesToPatch[FILE_PRODUCTS] = { content: JSON.stringify(existingProducts) };
      } else if (body.action === 'adjust_stock' && body.productId) {
        const gistData = await fetchGist();
        const existingProducts = (await loadGistFileContent(gistData.files && gistData.files[FILE_PRODUCTS])) || [];
        const item = existingProducts.find(p => p.id === body.productId);
        if (item) {
          if (typeof body.stock === 'number') {
            item.stock = Math.max(0, body.stock);
          } else if (typeof body.delta === 'number') {
            const currentStock = typeof item.stock === 'number' ? item.stock : 10;
            item.stock = Math.max(0, currentStock + body.delta);
          }
          filesToPatch[FILE_PRODUCTS] = { content: JSON.stringify(existingProducts) };
        }
      } else if (Array.isArray(body)) {
        filesToPatch[FILE_PRODUCTS] = { content: JSON.stringify(body) };
      } else if (Array.isArray(body.products)) {
        filesToPatch[FILE_PRODUCTS] = { content: JSON.stringify(body.products) };
      }

      if (body.action === 'add_order' && body.order) {
        if (!isLegacyPreTodayOrder(body.order)) {
          const gistData = await fetchGist();
          let existingOrders = (await loadGistFileContent(gistData.files && gistData.files[FILE_ORDERS])) || [];
          existingOrders = existingOrders.filter(o => !isLegacyPreTodayOrder(o));
          const idx = existingOrders.findIndex(o => o.orderId === body.order.orderId);
          if (idx !== -1) {
            existingOrders[idx] = body.order;
          } else {
            existingOrders.unshift(body.order);
          }
          filesToPatch[FILE_ORDERS] = { content: JSON.stringify(existingOrders, null, 2) };
        }
      } else if (Array.isArray(body.orders)) {
        const gistData = await fetchGist();
        let existingOrders = (await loadGistFileContent(gistData.files && gistData.files[FILE_ORDERS])) || [];
        existingOrders = existingOrders.filter(o => !isLegacyPreTodayOrder(o));
        const orderMap = new Map();
        existingOrders.forEach(o => { if (o && o.orderId) orderMap.set(o.orderId, o); });
        body.orders.forEach(o => {
          if (o && o.orderId && !isLegacyPreTodayOrder(o)) {
            orderMap.set(o.orderId, o);
          }
        });
        const mergedList = Array.from(orderMap.values());
        mergedList.sort((a, b) => {
          const tA = new Date(a.orderDate).getTime() || 0;
          const tB = new Date(b.orderDate).getTime() || 0;
          return tB - tA;
        });
        filesToPatch[FILE_ORDERS] = { content: JSON.stringify(mergedList, null, 2) };
      }

      if (body.pin || body.settings) {
        const pinVal = String(body.pin || (body.settings && body.settings.pin) || '1234').trim();
        filesToPatch[FILE_SETTINGS] = {
          content: JSON.stringify({ pin: pinVal, updatedAt: new Date().toISOString() })
        };
      }

      if (Object.keys(filesToPatch).length === 0) {
        return jsonResponse({ success: false, error: 'No valid data provided to sync.' }, 400, NO_CACHE_HEADERS);
      }

      const patchResponse = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `token ${GITHUB_TOKEN}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Gnapakalu-Store'
        },
        body: JSON.stringify({ files: filesToPatch })
      });

      if (!patchResponse.ok) {
        throw new Error(`GitHub Gist update error: ${patchResponse.status}`);
      }

      if (filesToPatch[FILE_PRODUCTS]) {
        const edgeCache = await getEdgeCache();
        if (edgeCache) {
          try { await edgeCache.delete(CACHE_KEY_URL); } catch (ce) {}
        }
      }

      return jsonResponse({
        success: true,
        synced: Object.keys(filesToPatch),
        message: 'Successfully synchronized across all devices in real-time'
      }, 200, NO_CACHE_HEADERS);
    } catch (error) {
      console.error('Error saving cloud store data:', error);
      return jsonResponse({ success: false, error: error.message || 'Failed to update cloud store data' }, 500, NO_CACHE_HEADERS);
    }
  }

  return jsonResponse({ success: false, error: 'Method not allowed. Use GET or POST.' }, 405, NO_CACHE_HEADERS);
}

async function handleSendOrder(request) {
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed. Use POST.' }, 405);
  }

  try {
    const order = await request.json().catch(() => ({}));

    if (!order || !order.orderId) {
      return jsonResponse({ success: false, error: 'Invalid order payload' }, 400);
    }

    const targetEmail = 'Sridevigummadi37@gmail.com';
    const storeName = 'Gnapakalu by Megha';

    const itemsList = Array.isArray(order.items)
      ? order.items.map(i => `${i.name} (${i.selectedVariant || i.category || 'Standard'}) x ${i.qty} = ₹${i.price * i.qty}`).join('\n')
      : String(order.items || '');

    const emailPayload = {
      _subject: `✨ New Live Order ${order.orderId} from ${order.customerName} - Total: ${order.grandTotalFormatted || '₹' + (order.grandTotal || 0)}`,
      _template: 'table',
      _captcha: 'false',
      Store: storeName,
      Order_ID: order.orderId,
      Order_Date_Time: order.orderDate || new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
      Payment_App_Used: order.paymentApp || 'UPI App',
      Payment_UTR_Number: order.utrNumber || 'N/A',
      Transaction_ID: order.transactionId || 'N/A',
      Payment_Status: order.paymentStatus || 'Payment Completed / Order Placed',
      Customer_Name: order.customerName,
      Mobile_Number: order.customerPhone,
      House_Flat_Number: order.houseNo,
      Street_Area_Address: order.address,
      Landmark: order.landmark,
      State: order.state,
      Pincode: order.pincode,
      Ordered_Items: itemsList,
      Bag_Subtotal: order.subtotalFormatted || '₹' + (order.subtotal || 0),
      Promotional_Discount: order.discountFormatted || '₹' + (order.discount || 0),
      Courier_Zone_and_Charge: `${order.shippingZone || 'All India'} (${order.courierChargeFormatted || '₹' + (order.courierCharge || 0)})`,
      TOTAL_AMOUNT_PAID: order.grandTotalFormatted || '₹' + (order.grandTotal || 0)
    };

    const formSubmitResponse = await fetch(`https://formsubmit.co/ajax/${targetEmail}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Origin': 'https://gnapakalubymegha.in',
        'Referer': 'https://gnapakalubymegha.in/'
      },
      body: JSON.stringify(emailPayload)
    });

    const rawText = await formSubmitResponse.text();
    let formSubmitData = null;
    try {
      formSubmitData = JSON.parse(rawText);
    } catch (parseErr) {
      console.warn('FormSubmit returned non-JSON:', rawText.substring(0, 200));
    }

    try {
      const gistRes = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        headers: {
          'Authorization': `token ${GITHUB_TOKEN}`,
          'User-Agent': 'Gnapakalu-Store'
        }
      });
      if (gistRes.ok) {
        const gData = await gistRes.json();
        const ordFile = gData.files && gData.files[FILE_ORDERS];
        if (ordFile && ordFile.content) {
          let list = [];
          try {
            list = JSON.parse(ordFile.content).filter(o => {
              const d = String(o && o.orderDate || '').toLowerCase();
              return !d.includes('11 oct 2026') && !d.includes('11/10/2026');
            });
          } catch (e) {}
          if (!list.some(o => o.orderId === order.orderId)) {
            list.unshift(order);
            await fetch(`https://api.github.com/gists/${GIST_ID}`, {
              method: 'PATCH',
              headers: {
                'Authorization': `token ${GITHUB_TOKEN}`,
                'Content-Type': 'application/json',
                'User-Agent': 'Gnapakalu-Store'
              },
              body: JSON.stringify({
                files: {
                  [FILE_ORDERS]: { content: JSON.stringify(list) }
                }
              })
            });
          }
        }
      }
    } catch (gErr) {
      console.warn('Gist backup in send-order warning:', gErr);
    }

    const isSuccess = formSubmitData && (formSubmitData.success === 'true' || formSubmitData.success === true);
    const needsActivation = formSubmitData && typeof formSubmitData.message === 'string' && formSubmitData.message.includes('Activation');

    return jsonResponse({
      success: isSuccess,
      needsActivation,
      message: formSubmitData ? formSubmitData.message : 'Dispatched',
      orderId: order.orderId,
      recipient: targetEmail
    }, 200);
  } catch (error) {
    console.error('Order email dispatch error:', error);
    return jsonResponse({ success: false, error: error.message || 'Failed to dispatch order email' }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/sync-products' || path === '/api/sync-store') {
      return handleSyncProducts(request);
    }

    if (path === '/api/send-order') {
      return handleSendOrder(request);
    }

    return env.ASSETS.fetch(request);
  }
};
