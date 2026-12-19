import type { Input } from './advisor'

export const EXAMPLE: Input = {
  scale: 100_000,
  schemaSql: `-- An online shop with a few indexes someone added along the way.
create table customers (
  id bigint generated always as identity primary key,
  email text not null,
  city text not null,
  created_at timestamptz not null default now()
);

create table orders (
  id bigint generated always as identity primary key,
  customer_id bigint not null references customers (id),
  status text not null check (status in ('delivered', 'shipped', 'paid', 'pending')),
  total numeric(10,2) not null,
  created_at timestamptz not null default now()
);

create table order_items (
  id bigint generated always as identity primary key,
  order_id bigint not null references orders (id),
  product_id integer not null,
  quantity integer not null,
  price numeric(10,2) not null
);

create index orders_status_idx on orders (status);
create index orders_status_total_idx on orders (status, total);
`,
  queries: [
    {
      id: 'q1',
      label: 'Customer order history',
      weight: 10,
      sql: `select id, status, total, created_at
from orders
where customer_id = 42
order by created_at desc
limit 20`,
    },
    {
      id: 'q2',
      label: 'Login by email',
      weight: 8,
      sql: `select id, city
from customers
where lower(email) = 'user77@example.com'`,
    },
    {
      id: 'q3',
      label: 'Items on an order',
      weight: 6,
      sql: `select product_id, quantity, price
from order_items
where order_id = 1234`,
    },
    {
      id: 'q4',
      label: 'Pending orders queue',
      weight: 3,
      sql: `select o.id, o.total, c.email
from orders o
join customers c on c.id = o.customer_id
where o.status = 'pending'
order by o.created_at
limit 50`,
    },
  ],
}
