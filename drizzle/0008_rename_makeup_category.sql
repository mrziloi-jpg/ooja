-- The "makeup" category is now called «آرایشی». Only renames it if it still has the original name,
-- so a name the store already changed in the admin is left alone.
UPDATE "categories" SET "name" = 'آرایشی' WHERE "slug" = 'makeup' AND "name" = 'آرایش پوست‌محور';
