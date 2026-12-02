package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

/** Home's text id rule (textIds.mjs), read on the phone only for a screen's items. */
public class TextIdsTest {
    @Test public void canonicalIdsStayAsTheyAre() {
        assertEquals("talk:ldsgc/ldsgc202510/12", TextIds.canonical("talk:ldsgc/ldsgc202510/12"));
        assertEquals("readalong:scripture/bom/sebom/31103", TextIds.canonical("readalong:scripture/bom/sebom/31103"));
        assertEquals("readalong:poetry/remedy/01", TextIds.canonical("readalong:poetry/remedy/01"));
        assertEquals("singalong:hymn/5", TextIds.canonical("singalong:hymn/5"));
    }

    @Test public void legacyFormsMapOntoTheCanonicalOnes() {
        assertEquals("talk:ldsgc/ldsgc202510/12", TextIds.canonical("readalong:talks/ldsgc/ldsgc202510/12"));
        assertEquals("talk:ldsgc/ldsgc202510/12", TextIds.canonical("readalong:talks/ldsgc202510/12"));
        assertEquals("talk:ldsgc/ldsgc202510/12", TextIds.canonical("talk:ldsgc202510/12"));
        assertEquals("singalong:hymn/5", TextIds.canonical("hymn:005"));
        assertEquals("singalong:hymn/5", TextIds.canonical("singalong:hymn/005"));
        assertEquals("readalong:poetry/remedy/01", TextIds.canonical("poem:remedy/01"));
        assertEquals("readalong:scripture/bom/sebom/31103", TextIds.canonical("scripture:bom/sebom/31103"));
    }

    @Test public void anythingElseIsUnchanged() {
        assertEquals("plex:123", TextIds.canonical("plex:123"));
        assertEquals("singalong:primary/2", TextIds.canonical("singalong:primary/2"));
        assertEquals("", TextIds.canonical(null));
        assertEquals("nocolon", TextIds.canonical("nocolon"));
    }

    @Test public void theKindByHomesRule() {
        assertEquals("talk", TextIds.kindOf("talk:ldsgc/ldsgc202510/12"));
        assertEquals("talk", TextIds.kindOf("readalong:talks/ldsgc202510/12"));
        assertEquals("scripture", TextIds.kindOf("readalong:scripture/bom/sebom/31103"));
        assertEquals("scripture", TextIds.kindOf("scripture:bom/sebom/31103"));
        assertEquals("poem", TextIds.kindOf("poem:remedy/01"));
        assertEquals("hymn", TextIds.kindOf("hymn:5"));
        assertEquals("hymn", TextIds.kindOf("singalong:hymn/5"));
        assertEquals("", TextIds.kindOf("singalong:primary/2"));
        assertEquals("", TextIds.kindOf("singalong:sacred/3"));
        assertEquals("", TextIds.kindOf("plex:1"));
        assertEquals("", TextIds.kindOf("talk:"));
        assertEquals("", TextIds.kindOf(null));
    }

    /** Home's textKindOf answers for containers too; the phone gives a kind only to one item's id (A15's shapes). */
    @Test public void containersHaveNoKind() {
        for (String container : new String[] { "talk:ldsgc/ldsgc202510", "talk:ldsgc202510", "talk:ldsgc",
                "readalong:talks/ldsgc202510", "readalong:scripture/bom", "readalong:scripture/bom/sebom",
                "scripture:nt", "readalong:scripture/xx/sebom/31103", "readalong:scripture/bom/sebom/alma",
                "readalong:poetry/remedy", "poem:remedy", "readalong:poetry/remedy/01/x", "singalong:hymn/",
                "singalong:hymn/abc", "hymn:", "talk:ldsgc//12", "text:talk/ldsgc/ldsgc202510", "text:scripture/bom/alma" }) {
            assertEquals(container, "", TextIds.kindOf(container));
            assertEquals("a container passes as it is: " + container, container, TextIds.leafCanonical(container));
        }
    }

    @Test public void oneItemsIdIsMadeCanonical() {
        assertEquals("talk:ldsgc/ldsgc202510/12", TextIds.leafCanonical("readalong:talks/ldsgc202510/12"));
        assertEquals("singalong:hymn/5", TextIds.leafCanonical("hymn:005"));
        assertEquals("readalong:scripture/nt/kjvf/23146", TextIds.leafCanonical("scripture:nt/kjvf/23146"));
        assertEquals("plex:7", TextIds.leafCanonical("plex:7"));
        assertEquals("", TextIds.leafCanonical(null));
    }
}
