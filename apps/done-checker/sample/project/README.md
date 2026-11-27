# tiny-shop-utils

Small helpers for an online shop. This library is invented for the done-checker demo.

## Functions

- `formatPrice(cents)` formats an amount in cents as dollars: `formatPrice(1250)` is `"$12.50"`.
- `slugify(title)` turns a product title into a URL slug: `slugify("Blue Mug, Large")` is
  `"blue-mug-large"`.

## Run the checks

```sh
node --test
node build.js
```
