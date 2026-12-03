export const ORDER_TRANSITIONS = Object.freeze({
  'Payment Pending': ['Order Placed', 'Cancelled'],
  'Order Placed': ['Packing', 'Shipped', 'Out for delivery', 'Delivered', 'Cancelled'],
  Packing: ['Shipped', 'Out for delivery', 'Delivered', 'Cancelled'],
  Shipped: ['Out for delivery', 'Delivered'],
  'Out for delivery': ['Delivered'],
  Delivered: [],
  Cancelled: ['Refund Required'],
  'Refund Required': ['Cancelled'],
});

export const canTransitionStatus = (fromStatus, toStatus) => {
  if (!fromStatus || !toStatus) return false;
  if (fromStatus === toStatus) return true;
  const allowed = ORDER_TRANSITIONS[fromStatus];
  if (!Array.isArray(allowed)) return false;
  return allowed.includes(toStatus);
};

export const buildStatusEntry = (status, by = 'system', at = new Date()) => ({
  status,
  by,
  at,
});

export const appendStatusHistory = (statusHistory = [], status, by = 'system', at = new Date()) => [
  ...statusHistory,
  buildStatusEntry(status, by, at),
];
