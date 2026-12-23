# HK Bus Arrivals

A personal PWA for finding Hong Kong bus stops near the device and seeing real-time arrivals.

## Language

**Operator**:
One of the four Hong Kong bus operators covered: KMB, Citybus, NLB, or GMB.
_Avoid_: Company, provider, agency

**Stop**:
A single direction-specific bus stop belonging to an **Operator**, with a fixed location. Each side of the road is a separate **Stop**.
_Avoid_: Station, checkpoint, bus stop

**Route**:
A service operated by an **Operator**, identified by a **Route code** and **Destination**, and serving a set of **Stops**.
_Avoid_: Line, service, bus number

**Route code**:
The **Operator**-assigned identifier of a **Route** (e.g. `1`, `A21`, `101`). Codes can repeat across **Operators**.
_Avoid_: Route number, route ID

**Destination**:
The terminal or direction label of a **Route** as shown to riders.
_Avoid_: Heading, endpoint, terminus

**ETA**:
The real-time, live-predicted arrival of a **Route** at a **Stop**. Timetable-derived "scheduled" estimates are not **ETAs**.
_Avoid_: Schedule, timetable, arrival time, scheduled time

**Nearby stop**:
A **Stop** whose straight-line distance from the device location is within the current **Search radius**.
_Avoid_: Closest stop, adjacent stop

**Nearest stop**:
The **Nearby stop** closest to the device location, shown in the app header.
_Avoid_: Closest stop, first stop

**Search radius**:
The user-configurable straight-line distance (10m–100m) that decides which **Stops** are **Nearby stops**.
_Avoid_: Range, proximity, distance threshold

**Stop index**:
The locally cached set of **Stops**, their coordinates and their **Route** memberships, used to find **Nearby stops** and the **Nearest stop**.
_Avoid_: Database, cache, stop list
