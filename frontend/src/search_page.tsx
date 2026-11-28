// import {react} from 'react'
import { useState, useEffect } from 'react'
import { Badge, Card, Divider, Group, Input, Stack, Text, Progress, MultiSelect, Select } from '@mantine/core'

import type { QueryResponse, SearchResult } from './types'
import { useNavigate, useSearchParams } from 'react-router-dom'

// replaced the ScorePills with visual bars to display the info
// thought it would be more interesting to look at
// also visually quicker to compare between cards than looking at direct value of ScorePill
function ScoreBar({label, value, displayValue, color}: {label: string; value: number | null; displayValue: string; color: string;}) {
  return (
    <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
      <Text size="xs" c="dimmed">
        {label}
      </Text>

      <Text size="sm" fw={700}>
        {displayValue}
      </Text>

      <Progress
        value={value == null ? 0 : Math.max(0, Math.min(100, value))}
        color={color}
        size="sm"
        radius="xl"
      />
    </Stack>
  );
}

function ResultCard({ result }: { result: SearchResult }) {
  const { doc, rating, difficulty, gpa, score } = result;
  const navigate = useNavigate();
  const syllabusPath = doc.code
    ? `/syllabus/${encodeURIComponent(doc.code)}`
    : null;

  return (
    <Card
      shadow="sm"
      padding="lg"
      radius="md"
      withBorder
      className={syllabusPath ? 'course-card' : undefined}
      onClick={() => {
        if (syllabusPath) navigate(syllabusPath);
      }}
      style={{
        cursor: syllabusPath ? 'pointer' : 'default',
      }}
    >
      <Stack gap="xs">
        <Group justify="space-between" align="flex-start">
          <Stack gap={2}>
            <Text fw={700} size="lg">
              {doc.course_code} — {doc.subtitle}
            </Text>

            <Text size="sm" c="dimmed">
              {doc.term} · Section {doc.section}
            </Text>
          </Stack>

          <Badge color="blue" variant="filled" size="lg">
            Score: {(score * 100).toFixed(1)}%
          </Badge>
        </Group>

        <Text size="sm" c="dimmed">
          {doc.instructors
            .map((instructor) => `${instructor.first} ${instructor.last}`)
            .join(", ")}
        </Text>

        <Divider />

        <Text size="sm" lineClamp={3}>
          {doc.description}
        </Text>

        <Group gap="md" grow align="flex-start">
          <ScoreBar
            label="Prof. Rating"
            value={rating == null ? null : rating * 100}
            displayValue={rating == null ? "N/A" : `${(rating * 100).toFixed(1)}%`}
            color="green"
          />

          <ScoreBar
            label="Prof. Difficulty"
            value={difficulty == null ? null : difficulty * 100}
            displayValue={difficulty == null ? "N/A" : `${(difficulty * 100).toFixed(1)}%`}
            color="orange"
          />

          <ScoreBar
            label="Course Avg. GPA"
            value={gpa == null ? null : gpa * 100}
            displayValue={gpa == null ? "N/A" : (gpa * 4).toFixed(2)}
            color="#A63737"
          />
        </Group>

        <Group justify="space-between" align="center">
          <Group gap="xs">
            {doc.has_text && (
              <Badge color="violet" variant="light">
                Has Syllabus
              </Badge>
            )}
          </Group>
        </Group>
      </Stack>
    </Card>
  );
}

// Determine academic level from the course number.
function getCourseLevel(courseNumber: string): string {
    const firstDigit = Number(courseNumber?.trim().charAt(0));

    if (firstDigit >= 1 && firstDigit <= 4) {
        return "undergraduate";
    }

    if (firstDigit >= 5 && firstDigit <= 9) {
        return "graduate";
    }

    return "unknown";
}

// ISSUE: cards with no stats are rated at 100% score and show up at the top despite having no rating/diff/GPA
// keep the original ranking result as passed by the backend's logic
// but cards with missing stats (prof rating, prof difficulty, course GPA) should be pushed down
// because there is no relevant information to prove why it ranks up there (it shouldn't)
function countMissingStats(result: SearchResult): number {
    return [
        result.rating,
        result.difficulty,
        result.gpa
    ].filter(value => value == null).length;
}

export default function SearchPage() {
    // ADDED: Read and update the query in the URL
    // added to allow for read/updating the query stored in the URL
    // will allow user to navigate back to existing results after viewing syllabus
    const [searchParams, setSearchParams] = useSearchParams();
    const [query, setQuery] = useState(
      () => searchParams.get('q') ?? ''
    );
    const [results, setResults] = useState<SearchResult[] | null>(null)
    // filtering based on term (Fall 2026, Spring 2027...)
    // probably useful. better to have only "relevant" syllabi in search as needed
    const [selectedTerms, setSelectedTerms] = useState<string[]>([]);

    // splits by undergraduate (first digit 1-4) and graduate (first digit 6+)
    const [courseLevel, setCourseLevel] = useState<string>("all");
    
    const availableTerms = [
      ...new Set(
          (results ?? [])
              .map(result => result.doc.term)
              .filter(term =>
                  typeof term === "string" &&
                  term.trim() !== ""
              )
      )
    ];

    // updated to push down cards with missing stats
    // Apply all active filters and prioritize complete statistics.
    const filteredResults = (results ?? [])
      .filter(result => {

          // Semester filter
          const matchesTerm =
              selectedTerms.length === 0 ||
              selectedTerms.includes(result.doc.term);

          // Undergraduate / graduate filter
          const matchesLevel =
              courseLevel === "all" ||
              getCourseLevel(result.doc.course_number) === courseLevel;

          // Result must satisfy both filters
          return matchesTerm && matchesLevel;
      })
      .sort((a, b) => {
          return countMissingStats(a) - countMissingStats(b);
      });


    useEffect(() => {
        if (query.trim() === '') {
            setResults(null);
            return;
        }

        const delay = setTimeout(async () => {
            try {
                const ENDPOINT = import.meta.env.DEV
                  ? "http://localhost:8000"         // in dev mode, connect to localhost backend
                  : "https://api.caseyroper.com"    // in build mode, connect to deployed backend

                const response = await fetch(`${ENDPOINT}/query?query_text=${encodeURIComponent(query)}`)
                const data: QueryResponse = await response.json()
                setResults(data[1])
            } catch (error) {
                console.error('Search failed:', error)
            }
        }, 500)

        return () => clearTimeout(delay)
    }, [query])
    return (
    <Stack>
      <Text size='xl'>Search</Text>
      <Input
        placeholder= 'Try "CSCE 221", "data structures", or "easy CSCE course"'
        value={query}
        onChange={(e) => {
          const newQuery = e.target.value;

          setQuery(newQuery);
          setSelectedTerms([]);

          // save query in URL so user can navigate back to their existing results page instead of wiping their progress
          setSearchParams(
            newQuery ? { q: newQuery } : {},
            { replace: true }
          );
        }}
      /> 
      
      {/* Filter bar */}
      {results && (
          <Group gap="sm" align="center" wrap="nowrap">

              <Text size="sm" fw={500}>
                  Filters:
              </Text>

              {/* Semester filter */}
              <MultiSelect
                  placeholder={
                      selectedTerms.length === 0
                          ? "All semesters"
                          : ""
                  }
                  data={availableTerms}
                  value={selectedTerms}
                  onChange={setSelectedTerms}
                  clearable
                  size="sm"
                  w={280}
                  hidePickedOptions
              />

              {/* Course level filter */}
              <Select
                  data={[
                      { value: "all", label: "All levels" },
                      { value: "undergraduate", label: "Undergraduate" },
                      { value: "graduate", label: "Graduate" }
                  ]}
                  value={courseLevel}
                  onChange={(value) => setCourseLevel(value ?? "all")}
                  allowDeselect={false}
                  size="sm"
                  w={180}
              />

          </Group>
      )}

      {query && results && <Text c="dimmed">{filteredResults.length} of {results.length} Result{results.length == 1 ? "" : "s"} for '{query}'</Text>}

      {filteredResults.map(result => (
          <ResultCard
              key={result.doc.id}
              result={result}
          />
      ))}

      {results && filteredResults.length === 0 && (
          <Text c="dimmed" ta="center" py="lg">
              No matching courses found.
              Try adjusting your filters or search query.
          </Text>
      )}
    </Stack>
  )
}