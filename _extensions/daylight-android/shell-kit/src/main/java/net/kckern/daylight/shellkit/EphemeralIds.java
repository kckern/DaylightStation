package net.kckern.daylight.shellkit;

/**
 * Whether an id names a shared video ({@code share:<job>}, as a content id, a play request
 * {@code p:share:<job>} or a container {@code c:share:<job>}): ephemeral, never remembered, kept or
 * resumed. The shell's one copy of the rule (the payload cannot depend on this module and keeps
 * its own; one fixture list, capabilities/media-service/ephemeral-ids.txt, is read by the tests of
 * both so they cannot drift). Pure.
 */
public final class EphemeralIds {
    private EphemeralIds() { }

    public static boolean isShare(String id) {
        return id != null && (id.startsWith("share:") || id.startsWith("p:share:") || id.startsWith("c:share:"));
    }
}
