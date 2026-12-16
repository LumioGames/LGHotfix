// 业务入口。整数资源槽 1 指向本次会话的 image/customer，2 指向本地化金额标签。
export function frame(): number {
  const orders = input('orders');
  const price = config('config/tuning', 'shop.price');
  let coins = orders * price;
  if (orders >= 3) {
    coins = coins + 2;
  }
  const total = state('bank') + coins;
  setState('bank', total);
  emit(1, 1, 0, 0, 1);
  emit(2, 2, total, 4, 8);
  return total;
}
