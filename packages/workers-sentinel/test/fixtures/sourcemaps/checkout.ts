// Source of the source-map fixtures (build.mjs bundles it twice, minified).
import { formatTotal } from './money';

export function applyCoupon(total: number, code: string): number {
	if (code !== 'HALF') {
		throw new RangeError(`Unknown coupon ${code}`);
	}
	return total / 2;
}

export function checkout(items: number[], code: string): string {
	const total = items.reduce((sum, price) => sum + price, 0);
	return formatTotal(applyCoupon(total, code));
}
