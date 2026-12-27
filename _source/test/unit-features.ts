/*
 * Mailfish – offline tests of the features built on the core: filters, composing and sending,
 * the TLS guard, account discovery, contacts with CardDAV, and the developer tools.
 * Nothing here needs a network; the only servers are the ones the tests start on 127.0.0.1.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import './unit-features-filters';
import './unit-features-compose';
import './unit-features-contacts';
import './unit-features-dev';
import './unit-features-import';
import './unit-features-lists';

export {};
