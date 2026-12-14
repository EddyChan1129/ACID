CREATE TABLE accounts (
    name VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    balance_cents INT NOT NULL,
    CONSTRAINT accounts_balance_range CHECK (balance_cents BETWEEN 0 AND 20000)
) ENGINE=InnoDB;
