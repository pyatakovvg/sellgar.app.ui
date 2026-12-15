# SSR state transfer

Transfer is internal framework infrastructure. The Next adapter creates one
TransferSession per application instance, imports its snapshot before constructing
the application and exports it after server preparation. The page passes
JSON.stringify(snapshot) to the client host; the host parses the string before
starting its application. Other adapters do not create a session or bind transfer
dependencies.

Consumers connect internally when they are constructed. They expose no restore
method and require no application registration. The supported consumers are
ApplicationStore, SessionRuntimeState, MetadataService, Collector and accepted
controller loader results. Entity and EntityCollection are not consumers.

## Addressing

Each consumer owns a slot within its runtime scope. Scope paths follow existing
application/router/route/module/widget/provider ownership. Router and route
segments use graph identities; route parameters are sorted before encoding.
Widgets use their declaration identity and existing runtime key. Providers use
their declaration identity. Collectors use their existing controller resource key.
Consequently, independent collectors do not share slots, even when they are
created in a different order in the browser.

The SSR adapter's source transform assigns declarations an identity derived from
their project-relative source path and class declaration position. It runs on
both server and browser sources, including anonymous/factory classes and decorated
declarations. Constructor names, instance counters and runtime Symbol values are
not transfer identities. ApplicationStore resolves transferred entries lazily
against the browser's own class key. Deployments must serve matching server and
browser builds; changing source positions changes declaration identities.

Live consumers cannot claim the same address. During initial preparation a failed
consumer may release its claim so a retry can restore the same seed. Successful
startup consumes claimed entries. Unclaimed lazy consumers retain their entries
until their first construction. Disposal removes live captures and ultimately
releases the session. Snapshots and consumer registries are never shared across
requests.

## Values and execution

The versioned JSON envelope preserves null and undefined, arrays and plain
objects. A tagged codec avoids collisions with user object fields. It rejects
cycles, plain-object accessors, functions, non-finite numbers and unsupported class
instances instead of silently discarding their state or prototype. Entity and
EntityCollection values use the internal domain-value codec: the SSR transform
automatically registers their final decorated constructors under stable declaration
identities. The codec serializes their data with class-transformer and recreates
them with browser constructors and existing @Type metadata. This registry belongs to its compiled runtime module, so separate server and client
bundles do not overwrite each other. It contains class declarations only, never
request state. Domain declarations have no transfer
dependency, registration, restore method or additional decorator. Snapshot validation
does not instantiate values: constructor resolution waits until the owning consumer
connects, so lazy modules can load their declarations first. Unknown constructors
and malformed values fail explicitly.

Collector items, cursor values and pending-reset status restore together.
The restored collection accepts the browser loader's own Symbol generation;
symbols do not cross JSON. Accepted loader results restore through the ordinary
loader transaction and skip the initial user loader call. Later revalidation uses
real loaders and advances each collection independently. Restoring a session phase
does not emit a new authentication transition.

## Verification

Run package scripts typecheck:core, typecheck:next and test:next. The transfer
integration test constructs independent server/browser applications, stringifies
and parses the snapshot, reverses widget creation order, checks initializer store
access without another request, then revalidates the module and both widgets.
Session tests cover rollback, lazy consumers, cleanup and invalid payloads.


ApplicationStore сериализует экземпляр класса-ключа через class-transformer и
восстанавливает его в локальный класс браузера с вложенными `@Type` полями.
Entity не становится отдельным потребителем transfer: её данными владеет стор.
Обычные plain values и сохранённое undefined сохраняют прежнюю форму и `has`.

After a receiving application's initial restore completes, its live capture registrations are released. Later runtime replacements do not register capture addresses or replay consumed seeds; unclaimed lazy consumers can still consume their seed once. A producing SSR session keeps collecting until its snapshot is captured.
