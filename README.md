# Energy Assistant

Home Assistant integration (HACS) with its own sidebar panel. Dark, card-based design, see [docs/DESIGN.md](docs/DESIGN.md).
The UI is English with a German translation (follows your Home Assistant language).

## Tabs

| Tab | Content |
|-----|---------|
| **Power** (German: Leistung) | The picture of the house with the flows of now, the card *Right now* (power, self-sufficiency, sources of the consumption, storages, savings of the day), history chart of the last 24 hours, power of individual devices |
| **Consumption** (German: Verbrauch) | One period picker (day, week, month, year) for the whole tab. On top the card *Consumption* with the picture of the house and, below it, the **balance** of your energy counters (only with energy counters, see below): rows with the energy of the period in kWh and the change to the period before, self-sufficiency and self-consumption as dials, and the chart *Energy per period* beside it. Below it the **devices** (only with devices set up): the base load of the house with its cost per year, the biggest consumers in kWh, the devices that are always on (standby) and the energy per label |
| **Devices** (German: Geräte) | Only with selected labels (settings, *Labels*): the energy of the devices grouped by label, for the chosen day, week, month or year (same period picker as the Consumption tab). On top a ring and a bar of the categories with kWh and share, the energy per hour, day or month as stacked bars (hover for the values) and, with energy counters, the part of the house that no category explains (*not assigned*); below one card per label with a ring and its devices (kWh and share, five at first, *Show all* for the rest) and its share of the house |
| **PV** | Only with PV Assistant: production, feed-in, self-consumption, self-sufficiency, forecast, storage, plant fault and the PV power by plant |
| **EV** | Only with EV Assistant: wallbox status and power, charge level, solar share, today's charging and the advice to charge before PV |
| **Costs** (German: Kosten) | Only with Tariffy: electricity price, what the grid import costs, what the feed-in earns and what the solar power saves per hour; the grid cost, the feed-in revenue and the balance of a **period** (same period picker as in the Consumption tab, with the change to the period before; needs energy counters); the cost per label; and the contract figures |
| **Payback** (German: Amortisation) | Only with Amortix: savings, investment, progress, remaining amount, savings per day, time left and payback date |
| **Settings** (gear icon, top right) | Change all sensors directly in the panel (see below). A second click on the gear leads back to the Power tab. |

**Narrow screens:** up to 900 px width the tab bar scrolls sideways within the screen (the active tab is centered) and, up to 640 px, the lists show the complete device names with the figures below or beside them.

**History chart:** the card next to the house shows the power of the last 24 hours in watts, in the style of the power chart of PV Assistant but computed from your own sensors (PV Assistant is not needed): production (with a light area), feed-in, storage (turquoise from the storage, pink into the storage), solar used directly, grid import and house consumption. Series without data are left out. The names stand at the line ends on wide screens; a tooltip with all values follows the pointer (the crosshair stays while the values update), and **Show as table** lists the hourly means.

**Tooltips:** all tooltips of the panel look the same, in the style of the history chart: the bars of the energy chart (title with the time, one row per series with a colored dot, the value in bold and the name), the rows of the device, area and label lists (share, sensors, original name), the filter buttons and the chips of the settings. The plain browser tooltip is not used any more; touch screens have no hover and so no tooltips.

**Devices tab:** the categories are the labels you selected in the settings, in that order, and the devices of a category are the power sensors that carry the label (the exclude list and the balance sensors do not count, like on the Labels card). A device that carries several selected labels belongs to the first one only, so nothing is counted twice. The energy comes from the long-term statistics of the power sensors (hourly means times their duration; they need the state class `measurement`), complete up to the running hour like the other cards. *Not assigned* is the consumption of the house from your energy counters (balance) minus what the categories explain; without energy counters there is no such part and the shares refer to the total of the categories. Nothing is created in Home Assistant for this tab (no sensors).

**Device names:** every device has one name that is used everywhere (device list, consumers, standby, tooltips of areas and labels, the settings, the names of its sensors): the display name you gave it with the pencil (or in the name field of the settings), else the name of its sensor without the word *Leistung* or *Power* at the end (*Staubsauger* instead of *Staubsauger Leistung*). Rename a device once and it changes everywhere (the entity id of existing sensors stays).

**Layout:** the picture and the card *Right now* come first, then the history. Below it **Devices**, **Areas** and **Labels** sit side by
side in one row, in this order and with the same height (missing cards leave more room to the others). On narrow screens
they stack. Areas and labels show their Home Assistant icon in front of the name (labels tinted with their color).

## Installation

1. Add this repository to HACS as a custom repository (category *Integration*) and install it.
2. Restart Home Assistant.
3. Add **Energy Assistant** under *Settings → Devices & services*.

## Configuration

Setup runs in three steps: **1. Grid and house**, **2. Solar and storage** (optional), **3. Devices** (optional).

All sensors are power sensors (`device_class: power`, W, kW or MW). Power is always displayed in whole watts.
Several sensors can be selected per category where noted, they are added up.
Separate and combined sensors can be mixed.

**Separate sensors** report positive values:

| Category | Multiple | Meaning |
|----------|----------|---------|
| Grid import | no | Power drawn from the grid |
| Grid export | no | Power fed into the grid |
| Solar production | yes | e.g. one sensor per inverter or roof area |
| From storage | yes | Discharge power of the batteries |
| To storage | yes | Charge power of the batteries |
| Storage charged from grid | no | Part of "To storage" that comes from the grid |

**Combined sensors** are signed and are split internally into the separate quantities:

| Category | Positive | Negative | Invert switch |
|----------|----------|----------|---------------|
| Grid combined | Import | Export | yes |
| Storage combined | Discharge | Charge | yes |

**Devices** (step 3): the Power tab lists the power of individual devices with a bar, highest first.
With EV Assistant the wallbox is a row of this list as well (**Wallbox · vehicle**, with the solar share of the session as tooltip). It is left out when the wallbox sensor is already one of the devices or was excluded.

- **Name patterns:** enter patterns with `*` as wildcard, e.g. `*_power` (or `*_leistung` for German entity names).
  Every power sensor whose name matches is listed, so new devices appear automatically.
  `?` matches one character. A pattern without a dot is compared with the part after `sensor.`,
  a pattern with a dot (`sensor.kitchen_*`) with the full entity id. Upper and lower case do not matter.
- **Only power entities:** only `sensor` entities with `device_class: power` are considered.
  Sensors that are part of the energy balance (grid, solar, storage, house) are never listed as devices.
- **Exclude patterns:** patterns like `alpha_ess_*` or `*_string_*` keep every matching sensor out of the list at once.
  In the Settings tab such sensors stay visible in the match list, struck through and locked, so you can see what the
  pattern removes. They do not end up in the exclude list below.
- **Exclude list:** not every sensor that matches a pattern is wanted. In the Settings tab all matches are listed
  with a checkbox each. Untick a sensor to exclude it, tick it again to bring it back. Excluded sensors stay in the
  list (struck through) and are collected in the **excluded sensors** field. With many matches use the filter box
  (searches names and entity ids) and **Exclude shown** / **Include shown**, which only act on the shown sensors.
- **Additional device sensors:** you can also pick single sensors, e.g. one without a matching name.
  Sensors picked here always stay in the list, even if they are on the exclude list or match an exclude pattern.
- The Power tab lists the devices one below the other in their own full-width row, strongest first. Next to each value
  the share of the house power is shown, and the bar has the same length (without a known house power the strongest
  device fills the bar). The three lists show the same number of rows before they fold: as many as the shortest list has, at least 5 and at most
  8. **Show all** unfolds the rest of a list. Devices below 5 W count as
  idle and are only counted. If a house power is known, the remainder is shown as "Other (not measured)".

In the panel's **Settings** tab the field shows live which sensors a pattern matches. Long match lists can be
narrowed with filter buttons: **Activity** (all / active, at least 5 W right now / inactive, below 5 W or no value) and
**Selection** (all / included / excluded), combinable with the text filter. **Exclude shown** and **Include shown** act on
what the filters show, e.g. one click excludes all inactive sensors.

**Renaming:** administrators see a pencil next to the name of every device in the list. Click it, type a new name and
press **Enter** (or leave the field) to save, **Esc** cancels, an empty name restores the original. The tooltip of a
renamed device shows the original name. The names are stored in the settings (`device_names`) and also used in the
tooltips of the Areas and Labels cards. Devices below 5 W are not listed and can be renamed once they are active.

**Labels:** in the Settings tab you pick labels from the list of labels that exist in Home Assistant. Only labels that
have power sensors are offered (plus labels you already selected, so you can unselect them). Each label shows how many
power sensors it has and their current power. Filters (activity: all / active / inactive, selection: all / selected /
not selected, plus a text filter) keep long lists manageable. The **Labels** card on the Power tab then shows one row per selected label
with the summed power of all its power sensors, plus share of the house power, bar, folding and idle count. A sensor
carries the labels of its entity and of its device. Unlike the devices **no name pattern is needed**, the label decides.
The exclusions still apply: sensors of the energy balance (grid, solar, storage, house), the exclude list and the exclude
patterns. A sensor with several selected labels counts in each of them. The labels are read over the `energy_assistant/labels`
WebSocket command, available to every user.

**Areas:** the **Areas** card sums up the power of the power sensors per Home Assistant area. The area is taken from the
entity, or from its device if the entity has none. Like for the labels **no name pattern is needed**, every power sensor
in the area counts. The sensors of the energy balance (grid, solar, storage, house), the exclude list and the exclude
patterns still apply. Areas show the value, the share of the house power and a bar, fold like the other lists and count
idle areas (< 5 W).

In the Settings tab you choose the areas the same way as the labels: a checkbox list of the areas of Home Assistant that
have power sensors (plus areas you already selected), with the number of sensors and their power, and the same filters
(activity, selection, text). **Nothing selected** shows all areas that have power sensors, plus a row **No area** for
sensors without an area (shown last). **With a selection** only the selected areas are shown, in the order of the list,
without the **No area** row. The card is hidden while no sensor belongs to an area.

If your sensor counts the other way round (e.g. charging positive), enable "Invert sign".
Direct house consumption (one sensor) is optional. If set, it is shown instead of being calculated.
Required: grid import, grid combined or house consumption.

Separate sensors win over combined ones: a combined sensor only fills in what no separate sensor covers, so the same flow is never counted twice. Separate production, import and export sensors ignore negative readings. **Self-sufficiency** is the share of the consumption that does not come from the grid, `(house − grid import) ÷ house`.

Without a house consumption sensor Energy Assistant calculates:

**House = solar + grid import + from storage − grid export − to storage**

**Directly used solar power** is:

**Solar direct = solar − export − (to storage − storage charged from grid)** (at least 0, at most solar and house power)

Without the optional "storage charged from grid" sensor the storage is assumed to be charged entirely from solar.
If it actually charges from the grid, the value is too low then.
The panel shows it as a tile, in the source bar and as a second line in the history. Under the tile the production is split up: how many percent go straight to the house, into the storage (the solar share of the charging) and into the grid, for example `40 % House · 60 % Storage`. The whole percentages add up to 100; parts that round to 0 % are left out.

### Config flow and options

The config flow (and the options, which can be changed later with *Configure*) has four steps: grid and house, solar and storage, **energy counters** and devices. The storage step now also asks for the charge level sensor, the capacity (kWh) and the minimum charge level (%). The energy step asks for the counters of the balance; if the Energy dashboard of Home Assistant is set up, its counters are suggested the first time and can be changed or removed. In the options, a field that you empty is cleared (before, the old value came back).

### Storages in the card *Right now*

With a **charge level sensor** (percent) in the settings (section *Solar and storage*) the card *Right now* of the Power tab has a **Storage** dial between the power and the savings: a donut with the charge level (the minimum level as the first, gray part), the level in the color of the charge (green from 60 %, amber from 25 %, red below), the power in the color of what the storage does (teal discharging, pink charging) and, with the **capacity** (kWh), when it is empty or full. With several storages (further charge level sensors) every storage has its own dial; its power and its time come from its own charge, discharge or combined power sensor when there are as many of them as storages (matched in the order of the settings), the capacity is shared equally.

**Picture of the Power tab:** the Power tab starts with a picture of the house and the card *Right now* beside it. The house has a distribution box on its wall, the junction of the house: the grid comes in underground (two dashed cables along the ground, import and feed-in), the sun comes down into the box from the panels, the car stands in front of the house and the storages are connected over a lane above the window. The lines show the flows of now from 1 W on (whole watts, thin dashed lines with a small arrow head); the power to the car is split into sun (the surplus of the production first) and grid, and its arrow has the color of the bigger source. The storages show their live charge level, with the sun at the top left (a moon at night, when nothing is produced). The card *Right now* has the power of the house (while a car charges with a line *House · Wallbox* under it), the self-sufficiency and every storage as a dial, a bar of the sources of the consumption (grid, solar used directly, storage; with several storages whose power sensors match them each storage has its own part), and the savings of the sun per hour right now and today (in money and kWh). A sentence below says what solar covered of your electricity needs today. The notices are in the top bar (see below), the history chart and the lists of devices, areas and labels follow below the card.

**Cost of the wallbox:** a wallbox does not always cost the grid price, when the car is charged with solar surplus the sun delivers part of it for free. With EV Assistant (and evcc in it) Energy Assistant takes the cost of the wallbox from its sensor *Home charging cost*: that is what the home charging really cost, with the price of every charging session. It is used for the row of the wallbox in the Consumption tab (the *Cost* of the opened row, for the shown period) and for the wallbox row of *Cost per device* in the Costs tab (day, week, month, year). It needs the wallbox power sensor of EV Assistant to be a device of Energy Assistant (in the list or with its own sensors). Without the sensor the cost is the energy at the grid price as before. The house totals (grid cost, savings) already count only what really came from the grid, so they are right; the cost sensors of devices, labels and areas that contain the wallbox still use the grid price.

### Notices

A **notice bar** in the top bar, between the tabs and the gear, appears when something needs attention, otherwise it is not there. It shows the most important notice (warnings before information) and the count of the others; a click opens the list of all of them:

- a **plant fault** reported by PV Assistant (with the plants),
- a **negative electricity price** of a dynamic tariff in Tariffy (information: using power now pays),
- a **device that uses more than usual**, without any setup: Energy Assistant compares every device with itself. If each of its last three full hours was clearly above the highest hourly mean it reached on the days before (at least 30 % and 20 W more, from the long-term statistics of the last 8 days), it is reported with its average and its usual maximum. A fridge or freezer that suddenly runs far longer than usual is caught this way, while a wallbox that regularly charges for hours is not, because that is its pattern. A device needs about two days of statistics (the power sensor needs the state class `measurement`) before it is judged,
- a **device that has been running for hours** (at least 200 W for 4 hours, breaks up to 15 minutes do not count; devices that never stopped in the last 24 hours, such as a heat pump, are not reported). This plain rule only applies to devices that have no pattern yet; a device with a pattern is judged by the point above,
- devices listed under **No notices for these devices** (settings, *Devices*) never trigger one of the two notices above,
- a **high base load**: the base load of the last 24 hours is at least 1.5 times and 50 W above the usual one (the median over the days before, from the long-term statistics of the house power sensor; it needs a house power sensor and three full days).

### Time zone

All periods and times (the day limits of the Consumption tab, the clock times in the history chart and its table, "empty at") use the **time zone of your Home Assistant instance** (*Settings → System → General*), not the one of the browser. Days with a clock change have 23 or 25 hours, zones with a half-hour offset work too. If the time zone is not known, the browser's is used.

### Consumption tab: base load and devices

The **Consumption** tab appears as soon as devices are set up (single sensors or name patterns) and needs no further setting. It reads the history of the last 24 hours (5-minute steps) of the device power sensors and the house power:

- **Base load:** the lowest 30-minute average of the house power, what never goes away, extrapolated to kWh per year and, with Tariffy, to the cost per year (price of the contract). It also says how much of it the always-on devices explain.
- **Biggest consumers today:** the power of the devices summed up since midnight in kWh, with the share and, with Tariffy, the cost of today.
- **Always on (standby):** the devices whose lowest 30-minute average of the last 24 hours is at least 2 W, with kWh and cost per year.

**Rows of the group cards:** the cards *Areas*, *Labels* and *Devices with sensors* of the Consumption tab behave like *Biggest consumers* and *Always on*: they show as many rows as the shortest of them has (at least 5, at most 8) and have the same height in a row; *Show all* unfolds the rest of one card, which then scrolls.

**Normal and avoidable standby:** every row of the *Always on (standby)* card has a **Normal** button. Mark the loads that are meant to run all the time (server cabinet, fridge) as normal: their bar turns grey and they no longer count as avoidable. What is left is the **avoidable standby**: the card title shows its power, its kWh per year and, with Tariffy, its cost per year (*Avoidable: 40 W · 350 kWh · 104.31 € per year*), and the base load card gets a tile *Avoidable standby*. Nothing is marked at first, so at the start all standby counts as avoidable. The marking is saved at once for everyone (administrators only; others see the buttons disabled); a failing save takes it back.

**Define standby devices:** in the settings (Devices section, also in the options of the integration) the field *Standby devices* takes the sensors that count as standby, e.g. router, NAS or fridge. As soon as it is filled, the *Always on* card lists exactly these devices (also below 2 W), with their lowest power in the period, and the *Always-on devices* tile sums them up. Left empty, the devices are detected automatically as before. A standby device is added to the device list even if no pattern finds it.

**Energy per label:** for every label that is selected in the settings (*Labels*), Energy Assistant creates one **energy total** in kWh (e.g. `sensor.energy_assistant_klima_energy_total`; with Home Assistant set to German `sensor.energy_assistant_klima_verbrauch_gesamt`, named like the English one otherwise; the language at the time the sensor is created decides, an existing sensor is not renamed when the language changes later). It sums up the power of the sensors that carry the label (the same sensors as on the Labels card of the Power tab; balance sensors and excluded sensors do not count) over time. It never goes back to 0 (state class `total_increasing`), so Home Assistant keeps its long-term statistics and the panel works out **day, week, month and year** from them; the value survives a restart. The sensor is created as soon as you select a label and removed when you deselect it, no reload needed; it counts from the moment it exists and has no history before. It can be used elsewhere in Home Assistant (dashboards, automations, the Energy dashboard). The sensors of the earlier versions (one for each day, week, month and year) are removed when Energy Assistant starts.

The **Labels card of the Consumption tab** does not use these sensors but the long-term statistics, so it shows every period with history (day, week, month, year, also earlier ones with the arrows): the statistics of the power sensors that carry the label are summed up (hourly means times their duration, daily means for month and year). The running day comes from the hourly and the running hour from the 5-minute statistics, so the card is complete up to now. The power sensors need the state class `measurement`; a label whose sensors only partly have statistics shows *n of m sensors*, and the missing ones are not counted. The cost of a label is only counted from the moment its cost sensors exist (the price of the past is not known).

**The same for areas:** every area that is selected in the settings (*Areas*) gets the same energy total and, with Tariffy, a cost total (e.g. `sensor.energy_assistant_wohnzimmer_energy_total`, German `…_wohnzimmer_verbrauch_gesamt`). The sensors of an area are the power sensors whose entity is in the area, or, without an area of their own, whose device is (like on the Areas card). They are created and removed with the selection, the Consumption tab shows an *Areas* card next to the *Labels* card (from the statistics, every period), and the Costs tab a *Cost per area* table. The protection against bad values and the choice of the tariff (*Tariff per area*) work like for labels. **Nothing is selected at first**, so a new installation creates no sensors; each selected label or area adds two (one with Tariffy missing), so select only what you need. With no area selected the Areas card of the Power tab still shows all areas, but no sensors exist.

**Devices with their own cost sensor:** in the device list of the settings every device has a **Sensors** button. A device you switch on gets, with Tariffy, one **cost total** (e.g. `sensor.energy_assistant_backofen_cost_total`, German `…_backofen_kosten_gesamt`) and **no energy sensor**: the panel works out the energy of a device from its power sensor (the statistics), only the cost cannot be worked out afterwards; switch it off and its sensor is deleted when you save (the long-term statistics stay in the database like for any deleted entity until you clear them under *Developer tools → Statistics*). **Nothing is selected at first**, and there is **no limit** to the number of devices (a counter shows what the selection creates: one sensor per device with Tariffy, so select what you need). Only devices that the filters and the exclude list show can be ticked first, and the selection is what you see in the box *Devices with their own cost sensor*, where you can also add or remove sensors. Below it every selected device has a **name** field, prefilled with the name the sensor would get (your display name, else the sensor name without the word *Leistung* or *Power*): a name typed there is the display name of the device and part of the sensor name, so it is set before the sensor exists. A name changed later (here or with the pencil in the Power tab) changes the name of the sensor within a minute, but not their entity id; Home Assistant lists the new name after a restart. With several Tariffy contracts a **tariff per device** can be chosen as for labels. A device whose source is gone or excluded later **keeps its sensor** until you switch it off (it stops counting while the source is missing). The Costs tab has a *Cost per device* table, and the Consumption tab a card *Devices with sensors* next to the *Areas* and *Labels* cards (three columns on a wide screen, fewer on narrower ones; from the statistics, every period). The consumption of all devices is shown in the *Biggest consumers* card anyway.

The cost tables of the Costs tab (per label, per area and per device) list the biggest cost first (by the year, then month, week and day).

**Cost per label:** when Tariffy provides an electricity price, a **cost total** per label is created as well (it never goes back to 0, state class `total`; unit and currency from the price). The cost is added up step by step: every minute and whenever a sensor or the price changes, the energy of that moment is multiplied by the unit price valid at that moment (the live price of a dynamic tariff if Tariffy has one). A change of the unit price therefore never changes what was already counted. The **Costs tab** shows day, week, month and year per label in the *Cost per label* card: the difference of the total at the end and at the start of the period from the long-term statistics (the running period with the live value), never today's price times the energy; the Consumption tab shows the kWh only. Without Tariffy (or while it has no usable price) there are no cost sensors; if the price disappears for a while the last known price is used. Cost totals exist for labels, areas and devices; devices have no energy total.

**The price of a kWh depends on the solar share:** a kWh from the own solar plant does not cost the grid price, it only costs what you lose by using it instead of feeding it in. The cost sensors of devices, labels and areas therefore price every step with `grid price x share + feed-in tariff x (1 - share)`, where the share is what the grid delivers of the consumption at that moment (grid import / consumption, like the self-sufficiency, power that charges the storage from the grid does not count; consumption is the house power sensor, else the balance of the separate sensors). With 100 % self-sufficiency a kWh costs the feed-in tariff of Tariffy (nothing if there is none), without any solar power the full price. This needs the sensors of the balance (at least the grid import); without them, with unusable readings or without consumption the grid price is used, never a lower one by guessing. The sensors show the price in use as the attributes `unit_price` and `grid_share`. The setting *Price every kWh at the grid price (ignore the solar share)* gives the old behaviour. The device rows of the Consumption tab use the share of the shown period.

**Tariff per label:** with more than one Tariffy electricity contract (e.g. household and heat pump) the settings (Labels section) offer a choice per selected label: *Default* is the first electricity contract, or pick the contract whose price should count, e.g. the heat pump tariff for the heat pump label. A chosen contract is never replaced by another one: if its price is briefly unavailable the last good price of that contract stays, if the contract is gone the label gets no cost until you choose again. Switching the tariff closes the running step with the old price first, so what was counted before stays.

**Protection against bad values:** the counters only grow within a period, so one wrong value would stay until the period ends. Therefore: a power sensor that reports text, NaN, infinity, a negative value or more than 100 kW keeps its last good value; unavailable, unknown or a missing sensor counts as 0 W; units other than W and kW are ignored. A pause of more than 5 minutes (restart, blocked system, clock jump) is not integrated, and time going backwards adds nothing. A price below 0 or above 10 per kWh is ignored (the last good price stays). A stored value that is not a sane number is not restored.

**Device evaluation:** every row has a small line of the device (24 hours, or the period) in front of its value, also in the Devices card of the Power tab, where the tooltip adds the energy of today. A row of the Consumption tab opens to a larger line and the figures of the device: energy and cost, average power, peak, always-on power and how long it has been running.

Devices that are unavailable now still count with their history; the wallbox row of EV Assistant has no history of its own and is not part of it.

**Period picker:** one picker on top of the Consumption tab for the balance and for the devices (the period is shared with the *Costs in the period* card of the Costs tab), **Day, Week, Month and Year** with arrows. *Day / today* is read from the history in 5-minute steps (as described above). Every other period comes from the long-term statistics of Home Assistant (the power sensors need the state class `measurement`): the energy of a device is its hourly means (daily means for a month or a year) times their duration, and the base load is the lowest hourly mean of the house and of every device in the period (at most the last 31 days of it). Without a house power sensor the house power is the balance of the separate sensors per hour, like the live value.

### Energy counters and the balance

For the **balance** at the top of the Consumption tab enter your energy counters in the Settings tab (section *Energy counters (kWh)*): PV production, grid import, grid export, to storage, from storage and, if you have one, the house consumption. These are cumulative kWh counters or utility meters; several counters per field are summed. If the **Energy dashboard** of Home Assistant is set up, a notice offers its counters with one button (read only, nothing is changed in the dashboard); save as usual.

The tab reads the long-term statistics of Home Assistant, so the history that already exists is used from the first day. Day (per hour), week from Monday and month (per day) and year (per month) can be paged through with the arrows. Consumption is the measured house counter, otherwise production + import + discharge − export − charge. A day is shown in half hours (from the 5-minute statistics, which Home Assistant only keeps for the last days, `purge_keep_days` is 10 by default; an older day is shown in hours). The chart shows the consumption as a white line over bars of its sources (solar used directly, from the storage, from the grid); feed-in and charging are not consumption and only appear in the tooltip and the table. Self-consumption is the share of the production that was not exported, self-sufficiency the share of the consumption that did not come from the grid. With Tariffy the grid cost and the feed-in revenue are valued with the price of the contract.

**Consumption card:** the first card of the Consumption tab, for the chosen period, beside the same picture of the house as in the Power tab (the flows show the kWh of the period, the picture and the card are as big as in the Power tab, and the period picker stands over the card). The card is called *Consumption today* (*of the day*, *of the week*, *of the month*, *of the year* for the other periods): the big number is the consumption of the house in kWh (while the car charged in the period, with a line *House · Wallbox* under it), beside it the self-sufficiency and the self-consumption of the period as dials, and under it the same bar of the sources as in the Power tab, in kWh (grid, solar used directly, storage; with several storages whose charge and discharge counters match them each storage has its own part). On the right the **savings** (the solar power used directly plus what came out of the storage, at the price of your Tariffy contract minus the feed-in revenue it would have brought; the storage costs that revenue divided by its round-trip efficiency from the PV Assistant sensor *Storage round-trip efficiency*; the price of the contract is used, not the price at the time; never below 0). Without a price there are no savings and no divider. At the top right the **kilometres driven electrically** and a sentence at the bottom. The kilometres need EV Assistant and the consumption of the car (kWh per 100 km) under *Energy counters*; the energy of the wallbox comes from the statistics of its power sensor (the state class `measurement`) or, without them, from the total counter of the home charging of EV Assistant. Without the consumption the sentence names the kWh, without a car it says how much of your electricity needs you cover yourself. The card is always there once the balance is loaded. The storage units in the picture show the charge level of every storage (now for the running period, the level at the end of the period for a past one, from the long-term statistics of the charge level sensor; the charge level sensor and the *Further storages* of the settings, up to four). With several storages every unit shows its own charging and discharging when you entered as many *Storage charge* and *Storage discharge* counters as storages, in the same order as the charge level sensors (otherwise the totals are shown).

**Past years by hand:** for years from before Home Assistant recorded your counters, enter the energy in the settings (*Energy counters*, *Past years (entered by hand)*): year, what (consumption, production, grid import or feed-in), kWh and, optionally, the cost. The pencil of a row loads it into the form to change it (year and kind too), the bin removes it. The year view of the balance then shows the entered values (with the change to the year before, self-sufficiency and self-consumption where the data is there, and a bar per entered year) for every kind that Home Assistant has **no statistics** for in that year; as soon as statistics exist for a kind they are used and the entered value is ignored. Only the year view uses it (not month, week or day). Entries are checked: a year from 1990 and not in the future, a finite number above 0 kWh within a plausible limit; anything else is dropped. The values are stored in the settings of the integration.

### PV Assistant (optional)

If the [PV Assistant](https://github.com/weskona/pv-assistant) integration is installed as well, Energy Assistant reads its configuration (read-only, nothing is stored or changed there). One rule decides which sensor goes where, for the config flow and the panel:

- **Config flow / options flow:** a first question asks whether to take over the sensors of PV Assistant. With "yes" the fields of the following steps are pre-filled and can still be changed.
- **Settings tab:** a notice at the top asks the same. The button (administrators) fills the fields: production power sensors (**Solar production**), storage sensors (combined with its sign, charging, discharging) and grid sensors (import, feed-in). Save as usual. Nothing is left out: a feed-in sensor that PV Assistant reports as negative values becomes the combined grid sensor, and separate charging and discharging sensors that report negative values count with their magnitude.
- **PV tab:** a card **PV today and tomorrow** (production, feed-in, self-consumption, self-sufficiency, forecast reached, benefit, storage, expected feed-in and best window of tomorrow, plant fault warning) and a card **PV by plant** with the plants (inverters with their strings, as set up in PV Assistant), their current power and share. The plant card appears when there are at least two plants.

Without PV Assistant nothing changes.

### Tariffy (optional)

If [Tariffy](https://github.com/weskona/tariffy) is installed, the **Costs** tab shows **Costs right now**: the electricity price (live for a dynamic tariff), the cost of the grid import, the earnings of the feed-in and the savings of the directly used solar power, each per hour, plus the contract figures (cost so far, balance so far, forecast for the contract end). The price comes from the first electricity contract, the feed-in tariff from any Tariffy contract that has one. Energy Assistant only reads Tariffy; without it nothing is shown and both run on their own.

### EV Assistant (optional)

If [EV Assistant](https://github.com/weskona/ev_assistant) is installed, the **EV** tab shows a **Wallbox** block for every vehicle: live status and charging power, charge level, solar share of the session, energy and cost of today, and the advice to charge before the PV production starts. Energy Assistant only reads EV Assistant (the sensors are found over the entity registry); without it nothing is shown and both run on their own.

### Amortix (optional)

If [Amortix](https://github.com/weskona/amortix) is installed, the **Payback** tab shows a card **Payback**: total savings, investment, progress, remaining amount, savings per day, time left and the expected payback date. When Amortix has an overview entry it is shown alone (it combines all other entries), otherwise every entry gets its own block. Energy Assistant only reads Amortix; without it nothing is shown and both run on their own.

### Sources from other integrations

The **Settings** tab ends with the card **Sources from other integrations**. It lists every sensor Energy Assistant takes from Tariffy, EV Assistant, PV Assistant and Amortix, grouped by integration (and by contract, vehicle or entry), with the current value and what it is used for. Everything is used at first. Untick a sensor and press **Save** to stop using it: it disappears from the tabs that need it, for example the **Wallbox** row in the device list or the savings, and stays in the list so you can tick it again. The choice is stored in `source_exclude`. For EV Assistant the list also shows the power sensor of the wallbox (from its settings), which is used for the energy that went to the car. Energy Assistant never changes the other integrations.

### Changing the settings

After the first setup in the config flow you can change everything in the panel itself:
open the **Settings** tab, add sensors by typing or picking from the list of power sensors, remove them with the ×
and press **Save**. The changes apply immediately, no restart or reload is needed.

- Only administrators can save. Other users see the settings read-only.
- Saving is blocked while neither grid import, grid combined nor house consumption is set.
- The same settings are still available via *Configure* on the integration.

The panel talks to the integration over two WebSocket commands, `energy_assistant/get_config` and
`energy_assistant/update_config` (admin only), and stores the result in the options of the config entry.

## Working together

Energy Assistant is meant to work as a team with [PV Assistant](https://github.com/weskona/pv-assistant), [Tariffy](https://github.com/weskona/tariffy), [EV Assistant](https://github.com/weskona/ev_assistant) and [Amortix](https://github.com/weskona/amortix): it reads them when they are installed (read only) and shows their data in its own tabs, and every one of them runs on its own. Which data is read, and the rules, are in [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

## Development

The panel is a single web component without a build step: `custom_components/energy_assistant/frontend/energy-assistant-panel.js`.

```bash
pip install -r requirements_test.txt && pytest
npm test
```

## Releases

Every merge to `main` that contains a new `version` in `custom_components/energy_assistant/manifest.json`
creates the tag `v<version>` and a GitHub release. The release notes come from the matching
`## [<version>]` section of `CHANGELOG.md`, which therefore must exist before merging.

## License

[MIT](LICENSE). The bundled font Outfit is licensed under the SIL Open Font License 1.1, see `custom_components/energy_assistant/frontend/fonts/OFL-Outfit.txt`.
