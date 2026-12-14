INSERT INTO accounts (name, balance_cents)
VALUES ('alice', 10000), ('bob', 5000), ('carol', 19000) AS seed
ON DUPLICATE KEY UPDATE balance_cents = seed.balance_cents;
