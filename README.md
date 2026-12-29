# Business Helper

Local foundation (A1) and working local orders/directories (A2), not a public release. Russian-language PWA with no required online account.

- Node.js 24+
- `npm ci --ignore-scripts`
- `npm test`: domain, simulated IndexedDB and service-worker routing tests.
- `npm run build`: type checking and static production bundle.
- Browser scenario: serve `apps/web/dist` over localhost; run `npm run test:browser` with `APP_URL` set to the local address and a compatible Playwright Chromium installed (or `CHROMIUM` pointing to an available executable).

Native-device acceptance is performed by version. The local order journal records money already received or refunded; it does not initiate payments. Server, external integrations, stock, and wider finance features remain separate stages. No online account or external service is required for the local foundation.

## Локальная резервная копия (A2.6a)

В **Настройки → Резервная копия → Скачать копию** сохраняется полный JSON формата 2: настройки, черновик первоначальной настройки, ревизии и журнал, заказы с историей записей оплат и возвратов, клиенты, каталог, исторические снимки связей и подтверждения операций. Это локальные данные, не онлайн-платежи. Файл содержит личные сведения клиентов: храните его в защищённом месте вне устройства. Импорт прежнего формата 1 явно восстанавливает только настройки и не заменяет заказы или справочники.

Восстановление сначала показывает проверенную копию и число записей. Полный импорт доступен в пустую базу или в тот же бизнес; чужой активный бизнес отклоняется. После явного подтверждения все данные заменяются в одной транзакции. При несогласованной истории, изменении данных после предпросмотра, неизвестном формате или сбое запись не подтверждается и прежние данные сохраняются. Слияние и табличный импорт здесь не предусмотрены. Ограничения полной копии: 16 МиБ UTF-8 и до 20 000 записей в каждом наборе; превышение не приводит к частичному восстановлению.

При успешной полной замене сохраняется одна предыдущая локальная копия, которую можно скачать отдельной кнопкой. Она не вложена в бизнес-архив и не защищает от потери устройства. Перед восстановлением закройте вкладки прежних версий приложения; текущая версия блокирует работу старых соединений после восстановления до повторного открытия. Права на восстановление не зависят от подписки. Реальные Android/Windows и браузерные загрузки/импорт проверяются отдельно от тестов IndexedDB.
