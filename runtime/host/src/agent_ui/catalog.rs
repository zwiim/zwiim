//! Zwiim's Agent UI catalog (design §6.1): which components and functions a
//! surface may use, and the shape of each prop. Component props follow the
//! A2UI 1.0 basic catalog (`catalogs/basic/v1/catalog.json`); Stat, Chart,
//! Table, Markdown, CodeBlock, Progress, Alert, Badge, Switch, Accordion,
//! KeyValue, Timeline, Rating, Avatar, Grid, Gauge, Carousel, Tooltip and
//! Link are Zwiim's. Video and AudioPlayer are left out.

/// What a prop holds.
#[derive(Debug, Clone, Copy)]
pub enum Kind {
    Str,
    Num,
    Int,
    Bool,
    /// One of these strings.
    Enum(&'static [&'static str]),
    /// A literal, a `{"@path"}` binding or a `{"@call"}`.
    Dynamic,
    /// A component id.
    Child,
    /// Component ids, or a template `{componentId, path}`.
    Children,
    /// `{event: {name, context?, userMessage?}}` or `{functionCall}`.
    Action,
    /// Tabs' `[{title, child}]`.
    Tabs,
    /// ChoicePicker's `[{label, value}]`.
    Options,
    /// Table's `[{field, label?, format?}]`.
    Columns,
    /// Chart's `[{field, label?}]`.
    ChartSeries,
    /// Anything; bindings and calls inside it are still checked.
    Any,
}

#[derive(Debug, Clone, Copy)]
pub struct Prop {
    pub name: &'static str,
    pub kind: Kind,
    pub required: bool,
}

const fn req(name: &'static str, kind: Kind) -> Prop {
    Prop {
        name,
        kind,
        required: true,
    }
}

const fn opt(name: &'static str, kind: Kind) -> Prop {
    Prop {
        name,
        kind,
        required: false,
    }
}

#[derive(Debug)]
pub struct Component {
    pub name: &'static str,
    pub props: &'static [Prop],
    /// Takes `@checks` (A2UI's `Checkable`).
    pub checkable: bool,
}

const JUSTIFY: Kind = Kind::Enum(&[
    "start",
    "center",
    "end",
    "spaceBetween",
    "spaceAround",
    "spaceEvenly",
    "stretch",
]);
const ALIGN: Kind = Kind::Enum(&["start", "center", "end", "stretch"]);

pub const COMPONENTS: &[Component] = &[
    Component {
        name: "Text",
        props: &[
            req("text", Kind::Dynamic),
            opt("variant", Kind::Enum(&["caption", "body"])),
        ],
        checkable: false,
    },
    Component {
        name: "Image",
        props: &[
            req("url", Kind::Dynamic),
            opt("description", Kind::Dynamic),
            opt(
                "fit",
                Kind::Enum(&["contain", "cover", "fill", "none", "scaleDown"]),
            ),
            opt(
                "variant",
                Kind::Enum(&[
                    "icon",
                    "avatar",
                    "smallFeature",
                    "mediumFeature",
                    "largeFeature",
                    "header",
                ]),
            ),
        ],
        checkable: false,
    },
    Component {
        name: "Icon",
        props: &[req("name", Kind::Any)],
        checkable: false,
    },
    Component {
        name: "Row",
        props: &[
            req("children", Kind::Children),
            opt("justify", JUSTIFY),
            opt("align", ALIGN),
        ],
        checkable: false,
    },
    Component {
        name: "Column",
        props: &[
            req("children", Kind::Children),
            opt("justify", JUSTIFY),
            opt("align", ALIGN),
        ],
        checkable: false,
    },
    Component {
        name: "List",
        props: &[
            req("children", Kind::Children),
            opt("direction", Kind::Enum(&["vertical", "horizontal"])),
            opt("align", ALIGN),
        ],
        checkable: false,
    },
    Component {
        name: "Card",
        props: &[req("child", Kind::Child)],
        checkable: false,
    },
    Component {
        name: "Tabs",
        props: &[req("tabs", Kind::Tabs)],
        checkable: false,
    },
    Component {
        name: "Modal",
        props: &[req("trigger", Kind::Child), req("content", Kind::Child)],
        checkable: false,
    },
    Component {
        name: "Divider",
        props: &[opt("axis", Kind::Enum(&["horizontal", "vertical"]))],
        checkable: false,
    },
    Component {
        name: "Button",
        props: &[
            req("child", Kind::Child),
            req("action", Kind::Action),
            opt("variant", Kind::Enum(&["default", "primary", "borderless"])),
        ],
        checkable: true,
    },
    Component {
        name: "TextField",
        props: &[
            req("label", Kind::Dynamic),
            req("value", Kind::Dynamic),
            opt("placeholder", Kind::Dynamic),
            opt(
                "variant",
                Kind::Enum(&["longText", "number", "shortText", "obscured", "search"]),
            ),
        ],
        checkable: true,
    },
    Component {
        name: "CheckBox",
        props: &[req("label", Kind::Dynamic), req("value", Kind::Dynamic)],
        checkable: true,
    },
    Component {
        name: "ChoicePicker",
        props: &[
            req("options", Kind::Options),
            req("value", Kind::Dynamic),
            opt("label", Kind::Dynamic),
            opt(
                "variant",
                Kind::Enum(&["multipleSelection", "mutuallyExclusive"]),
            ),
            opt(
                "displayStyle",
                Kind::Enum(&["checkbox", "chips", "dropdown"]),
            ),
            opt("filterable", Kind::Bool),
        ],
        checkable: true,
    },
    Component {
        name: "Slider",
        props: &[
            req("max", Kind::Num),
            req("value", Kind::Dynamic),
            opt("min", Kind::Num),
            opt("steps", Kind::Int),
            opt("label", Kind::Dynamic),
        ],
        checkable: true,
    },
    Component {
        name: "DateTimeInput",
        props: &[
            req("value", Kind::Dynamic),
            opt("enableDate", Kind::Bool),
            opt("enableTime", Kind::Bool),
            opt("min", Kind::Any),
            opt("max", Kind::Any),
            opt("label", Kind::Dynamic),
        ],
        checkable: true,
    },
    Component {
        name: "Stat",
        props: &[
            req("label", Kind::Dynamic),
            req("value", Kind::Dynamic),
            opt("caption", Kind::Dynamic),
            opt("trend", Kind::Enum(&["up", "down", "flat"])),
            opt("trendData", Kind::Dynamic),
        ],
        checkable: false,
    },
    Component {
        name: "Chart",
        props: &[
            req(
                "kind",
                Kind::Enum(&["bar", "line", "area", "pie", "donut", "scatter", "radar"]),
            ),
            req("data", Kind::Dynamic),
            req("x", Kind::Str),
            req("series", Kind::ChartSeries),
            opt("title", Kind::Dynamic),
            opt("format", Kind::Enum(&["number", "currency", "percent"])),
            opt("currency", Kind::Dynamic),
            opt("stacked", Kind::Bool),
        ],
        checkable: false,
    },
    Component {
        name: "Table",
        props: &[
            req("columns", Kind::Columns),
            req("rows", Kind::Dynamic),
            opt("currency", Kind::Dynamic),
            opt("sortable", Kind::Bool),
        ],
        checkable: false,
    },
    Component {
        name: "Markdown",
        props: &[req("text", Kind::Dynamic)],
        checkable: false,
    },
    Component {
        name: "CodeBlock",
        props: &[req("code", Kind::Dynamic), opt("language", Kind::Dynamic)],
        checkable: false,
    },
    Component {
        name: "Progress",
        props: &[
            req("value", Kind::Dynamic),
            opt("max", Kind::Dynamic),
            opt("label", Kind::Dynamic),
        ],
        checkable: false,
    },
    Component {
        name: "Alert",
        props: &[
            req("text", Kind::Dynamic),
            opt("title", Kind::Dynamic),
            opt("tone", Kind::Enum(&["info", "success", "warning", "error"])),
        ],
        checkable: false,
    },
    Component {
        name: "Badge",
        props: &[
            req("text", Kind::Dynamic),
            opt(
                "tone",
                Kind::Enum(&["neutral", "info", "success", "warning", "error", "brand"]),
            ),
        ],
        checkable: false,
    },
    Component {
        name: "Switch",
        props: &[req("label", Kind::Dynamic), req("value", Kind::Dynamic)],
        checkable: true,
    },
    Component {
        name: "Accordion",
        // The same `[{title, child}]` as Tabs, so its children are checked.
        props: &[req("items", Kind::Tabs), opt("multiple", Kind::Bool)],
        checkable: false,
    },
    Component {
        name: "KeyValue",
        props: &[req("items", Kind::Dynamic)],
        checkable: false,
    },
    Component {
        name: "Timeline",
        props: &[req("items", Kind::Dynamic)],
        checkable: false,
    },
    Component {
        name: "Rating",
        props: &[
            req("value", Kind::Dynamic),
            opt("max", Kind::Int),
            opt("label", Kind::Dynamic),
            opt("editable", Kind::Bool),
        ],
        checkable: true,
    },
    Component {
        name: "Avatar",
        props: &[
            req("name", Kind::Dynamic),
            opt("size", Kind::Enum(&["sm", "md", "lg"])),
        ],
        checkable: false,
    },
    Component {
        name: "Grid",
        props: &[
            req("children", Kind::Children),
            opt("minColumnWidth", Kind::Num),
        ],
        checkable: false,
    },
    Component {
        name: "Gauge",
        props: &[
            req("value", Kind::Dynamic),
            opt("min", Kind::Dynamic),
            opt("max", Kind::Dynamic),
            opt("label", Kind::Dynamic),
            opt("format", Kind::Enum(&["number", "currency", "percent"])),
            opt("currency", Kind::Dynamic),
        ],
        checkable: false,
    },
    Component {
        name: "Carousel",
        props: &[req("children", Kind::Children)],
        checkable: false,
    },
    Component {
        name: "Tooltip",
        props: &[req("child", Kind::Child), req("text", Kind::Dynamic)],
        checkable: false,
    },
    Component {
        name: "Link",
        props: &[req("text", Kind::Dynamic), req("url", Kind::Dynamic)],
        checkable: false,
    },
];

/// Props every component takes besides its own.
pub const COMMON: &[Prop] = &[
    opt("weight", Kind::Num),
    opt("@accessibility", Kind::Any),
    opt("@metadata", Kind::Any),
];

pub fn component(name: &str) -> Option<&'static Component> {
    COMPONENTS.iter().find(|c| c.name == name)
}

#[derive(Debug)]
pub struct Function {
    pub name: &'static str,
    pub required: &'static [&'static str],
    pub optional: &'static [&'static str],
    /// Takes other named args (`calc` and `series` read them by name).
    pub named: bool,
    /// Runs only from a click (A2UI `requiresUserActivation`).
    pub needs_click: bool,
}

const fn f(
    name: &'static str,
    required: &'static [&'static str],
    optional: &'static [&'static str],
) -> Function {
    Function {
        name,
        required,
        optional,
        named: false,
        needs_click: false,
    }
}

pub const FUNCTIONS: &[Function] = &[
    f("required", &["value"], &[]),
    f("regex", &["value", "pattern"], &[]),
    f("length", &["value"], &["min", "max"]),
    f("numeric", &["value"], &["min", "max"]),
    f("email", &["value"], &[]),
    f("formatString", &["value"], &[]),
    f("formatNumber", &["value"], &["decimals", "grouping"]),
    f(
        "formatCurrency",
        &["value", "currency"],
        &["decimals", "grouping"],
    ),
    f("formatDate", &["value", "format"], &[]),
    f(
        "pluralize",
        &["value", "other"],
        &["zero", "one", "two", "few", "many"],
    ),
    Function {
        needs_click: true,
        ..f("openUrl", &["url"], &[])
    },
    f("and", &["values"], &[]),
    f("or", &["values"], &[]),
    f("not", &["value"], &[]),
    Function {
        named: true,
        ..f("calc", &["expression"], &[])
    },
    Function {
        named: true,
        ..f("series", &["count", "item"], &["variable", "start"])
    },
    f("filter", &["rows"], &["query", "keys"]),
];

pub fn function(name: &str) -> Option<&'static Function> {
    FUNCTIONS.iter().find(|f| f.name == name)
}
