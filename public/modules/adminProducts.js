import { getProducts as fetchProducts, getProductsMeta as fetchProductsMeta, getProductById as fetchProductById } from './product.js';

export async function getProducts() {
  return await fetchProducts();
}

export async function getProductsMeta() {
  return await fetchProductsMeta();
}

export async function getProductById(id, bypassCache = false) {
  return await fetchProductById(id, bypassCache);
}

export async function addProductToDB(product) {
  const res = await fetch('/api/products', {
    method: 'POST',
    body: JSON.stringify(product),
    headers: { 'Content-Type': 'application/json' }
  });

  if (!res.ok) {
    const text = await res.text();
    let errorMsg = res.statusText;
    try {
      const json = JSON.parse(text);
      if (json.error) errorMsg = json.error;
    } catch (e) {
      if (text) errorMsg = text;
    }
    throw new Error(`${res.status} - ${errorMsg}`);
  }
  return await res.json();
}

export async function deleteProductFromDB(id) {
  const res = await fetch('/api/products', {
    method: 'DELETE',
    body: JSON.stringify({ id }),
    headers: { 'Content-Type': 'application/json' }
  });
  if (!res.ok) throw new Error('Erro ao deletar produto');
}

export async function calculateProfit(existingProducts = null) {
  const products = existingProducts || await fetchProductsMeta();
  return products.reduce((acc, p) => acc + (parseFloat(p.price) || 0), 0);
}
